
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {QMSBase} from "./Base.t.sol";
import {QMSForwarder} from "../QMSForwarder.sol";
import {QuotaGuard} from "../QuotaGuard.sol";
import {SponsorVault} from "../SponsorVault.sol";
import {GaslessCounter} from "../examples/GaslessCounter.sol";
import {ISponsorRegistry} from "../interfaces/ISponsorRegistry.sol";
import {ISessionManager} from "../interfaces/ISessionManager.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

contract GaslessIntegrationTest is QMSBase {
    address internal relayer3 = makeAddr("relayer3");

    function _balanceInvariant() internal view {
        uint256 total;
        uint256 n = registry.appCount();
        for (uint256 i = 1; i <= n; ++i) total += vault.balanceOf(i);
        total += vault.creditsOf(relayer) + vault.creditsOf(relayer2) + vault.creditsOf(relayer3);
        assertEq(address(vault).balance, total, "vault balance == sum(app balances) + sum(credits)");
        for (uint256 i = 1; i <= n; ++i) assertEq(vault.reservedOf(i), 0);
    }

    function _allowRelayers() internal {
        vm.startPrank(sponsor);
        registry.setRelayer(appId, relayer2, true);
        registry.setRelayer(appId, relayer3, true);
        vm.stopPrank();
    }

    function _quotaPolicy(uint128 dTx, uint128 uTx) internal {
        _setPolicy(ISponsorRegistry.Policy(dTx, uTx, 5_000_000, 50 ether, 300_000, 100 gwei, 0));
    }

    function _tryInc(address by, address from_, uint256 pk) internal returns (bool ok, bytes4 err) {
        QMSForwarder.ForwardRequest memory q = _req(from_, _inc());
        bytes memory sig = _sign(pk, q);
        vm.prank(by);
        try fwd.execute(q, sig) {
            ok = true;
        } catch (bytes memory e) {
            if (e.length >= 4) err = bytes4(e);
        }
    }

    // ------------------------------------------------------------ end to end lifecycle

    function test_E2E_Lifecycle_SponsorRelayerUserSession() public {
        address newSponsor = makeAddr("newSponsor");
        address newRelayer = makeAddr("newRelayer");
        vm.deal(newSponsor, 10 ether);
        vm.startPrank(newSponsor);
        uint256 id = registry.registerApp("e2e", newSponsor, _policy());
        assertFalse(registry.isActive(id), "inactive until sponsor activates");
        registry.setTarget(id, address(counter), true);
        registry.setSelector(id, address(counter), GaslessCounter.increment.selector, true);
        registry.setRelayer(id, newRelayer, true);
        vault.depositFor{value: 5 ether}(id);
        vm.stopPrank();

        QMSForwarder.ForwardRequest memory q = _req(user, _inc());
        q.appId = id;
        bytes memory sig = _sign(userPk, q);
        vm.expectRevert(QMSForwarder.InactiveApp.selector);
        _exec(newRelayer, q, sig);

        vm.prank(newSponsor);
        registry.setActive(id, true);
        (bool ok,) = _exec(newRelayer, q, sig);
        assertTrue(ok);

        // session-based second call by the same user, via the same app
        (address[] memory ts, bytes4[] memory ss) = _perms(address(counter), GaslessCounter.increment.selector);
        ISessionManager.SessionAuthorization memory a = _auth(user, sessionKey, id, ts, ss, uint64(block.timestamp + 1 days), 2, 1);
        sessions.registerSession(a, ts, ss, _signAuth(userPk, a));
        q = _req(user, _inc());
        q.appId = id;
        (ok,) = _exec(newRelayer, q, _sign(sessionPk, q));
        assertTrue(ok);
        assertEq(counter.value(), 2);

        uint256 credits = vault.creditsOf(newRelayer);
        assertGt(credits, 0);
        assertEq(vault.balanceOf(id), 5 ether - credits);

        vm.prank(newRelayer);
        vault.claimCredits(payable(payout));
        assertEq(payout.balance, credits);
        vm.prank(newSponsor);
        vault.withdraw(id, 5 ether - credits, payable(newSponsor));
        assertEq(newSponsor.balance, 10 ether - credits, "sponsor only paid the actual gas cost");
        assertEq(vault.balanceOf(id), 0);
        assertEq(address(vault).balance, FUND, "only the other app's escrow remains");
        _balanceInvariant();
    }

    // ------------------------------------------------------------ backend cannot bypass quotas

    function test_Backend_AuthorizedRelayerCannotExceedAppDailyQuota() public {
        _allowRelayers();
        _quotaPolicy(4, 4);
        address[3] memory rels = [relayer, relayer2, relayer3];
        for (uint256 i; i < 4; ++i) {
            (bool ok,) = _tryInc(rels[i % 3], i % 2 == 0 ? user : user2, i % 2 == 0 ? userPk : user2Pk);
            assertTrue(ok);
        }
        // the quota is exhausted: every authorized relayer x every user combination is rejected
        for (uint256 r; r < 3; ++r) {
            (bool a, bytes4 e1) = _tryInc(rels[r], user, userPk);
            (bool b, bytes4 e2) = _tryInc(rels[r], user2, user2Pk);
            (bool c, bytes4 e3) = _tryInc(rels[r], user3, user3Pk);
            assertFalse(a || b || c);
            assertEq(e1, QuotaGuard.AppTxQuotaExceeded.selector);
            assertEq(e2, QuotaGuard.AppTxQuotaExceeded.selector);
            assertEq(e3, QuotaGuard.AppTxQuotaExceeded.selector);
        }
        assertEq(counter.value(), 4, "never more executions than the daily quota");
        (uint256 used,,,) = quota.usage(appId, user, DAY0 / 1 days);
        assertEq(used, 4);
        // the sponsor (not the backend) is the only one who can raise the limit
        _quotaPolicy(5, 5);
        (bool ok,) = _tryInc(relayer, user3, user3Pk);
        assertTrue(ok);
        _balanceInvariant();
    }

    function test_Backend_SessionsAndManyRelayersCannotBypassAppQuota() public {
        _allowRelayers();
        _quotaPolicy(3, 3);
        _registerSession(user, userPk, sessionKey, 50, 1);
        _registerSession(user2, user2Pk, sessionKey2, 50, 2);
        // 3 executions: one direct, two via sessions, spread over relayers
        (bool ok,) = _tryInc(relayer, user3, user3Pk);
        assertTrue(ok);
        (ok,) = _tryInc(relayer2, user, sessionPk); // session key signs for `user`
        assertTrue(ok);
        (ok,) = _tryInc(relayer3, user2, sessionPk2);
        assertTrue(ok);
        for (uint256 r; r < 3; ++r) {
            address by = r == 0 ? relayer : r == 1 ? relayer2 : relayer3;
            bytes4 e;
            (ok, e) = _tryInc(by, user, sessionPk);
            assertFalse(ok);
            assertEq(e, QuotaGuard.AppTxQuotaExceeded.selector);
            (ok, e) = _tryInc(by, user2, sessionPk2);
            assertFalse(ok);
            assertEq(e, QuotaGuard.AppTxQuotaExceeded.selector);
        }
        assertEq(counter.value(), 3);
        assertEq(sessions.getSession(user, sessionKey).used, 1, "rejected calls do not burn session calls");
    }

    function test_Backend_ManyRelayersAndSessionsCannotBypassPerUserQuota() public {
        _allowRelayers();
        _quotaPolicy(20, 2);
        _registerSession(user, userPk, sessionKey, 50, 1);
        _registerSession(user, userPk, sessionKey2, 50, 2);
        (bool ok,) = _tryInc(relayer, user, userPk);
        assertTrue(ok);
        (ok,) = _tryInc(relayer2, user, sessionPk);
        assertTrue(ok);
        address[3] memory rels = [relayer, relayer2, relayer3];
        for (uint256 r; r < 3; ++r) {
            bytes4 e;
            (ok, e) = _tryInc(rels[r], user, userPk);
            assertEq(e, QuotaGuard.UserTxQuotaExceeded.selector);
            (ok, e) = _tryInc(rels[r], user, sessionPk);
            assertEq(e, QuotaGuard.UserTxQuotaExceeded.selector);
            (ok, e) = _tryInc(rels[r], user, sessionPk2);
            assertEq(e, QuotaGuard.UserTxQuotaExceeded.selector);
        }
        assertEq(counter.value(), 2);
        // a different user is unaffected
        (ok,) = _tryInc(relayer3, user2, user2Pk);
        assertTrue(ok);
    }

    function test_Backend_CannotOverspendReimbursementCap() public {
        _quotaPolicy(1000, 1000);
        uint128 cap = 0.02 ether;
        _setPolicy(ISponsorRegistry.Policy(1000, 1000, 50_000_000, cap, 300_000, 100 gwei, 0));
        uint256 okCount;
        for (uint256 i; i < 40; ++i) {
            (bool ok, bytes4 e) = _tryInc(relayer, user, userPk);
            if (!ok) {
                assertEq(e, QuotaGuard.AppSpendQuotaExceeded.selector);
                break;
            }
            ++okCount;
        }
        assertGt(okCount, 0);
        assertLt(okCount, 40);
        assertLe(vault.creditsOf(relayer), cap);
        // next UTC day the cap resets
        vm.warp(DAY0 + 1 days);
        (bool ok2,) = _tryInc(relayer, user, userPk);
        assertTrue(ok2);
    }

    // ------------------------------------------------------------ UTC day rollover end to end

    function test_DayRollover_RestoresServiceAndKeepsHistory() public {
        _quotaPolicy(2, 2);
        assertTrue(_relayInc());
        assertTrue(_relayInc());
        (bool ok, bytes4 e) = _tryInc(relayer, user2, user2Pk);
        assertFalse(ok);
        assertEq(e, QuotaGuard.AppTxQuotaExceeded.selector);
        vm.warp(DAY0 + 1 days);
        assertTrue(_relayInc());
        assertTrue(_relayInc());
        (ok, e) = _tryInc(relayer, user2, user2Pk);
        assertFalse(ok);
        assertEq(counter.value(), 4);
        (uint256 d0,,,) = quota.usage(appId, user, DAY0 / 1 days);
        (uint256 d1,,,) = quota.usage(appId, user, DAY0 / 1 days + 1);
        assertEq(d0, 2);
        assertEq(d1, 2);
        _balanceInvariant();
    }

    // ------------------------------------------------------------ two apps

    function test_TwoApps_FundsQuotasAndSponsorsFullyIsolated() public {
        _setupApp2();
        // run both apps
        for (uint256 i; i < 3; ++i) {
            assertTrue(_relayInc(relayer, user, userPk));
            QMSForwarder.ForwardRequest memory q = _req(user2, _inc());
            q.appId = appId2;
            (bool ok,) = _exec(relayer2, q, _sign(user2Pk, q));
            assertTrue(ok);
        }
        // credits of each relayer came exclusively from its own app
        assertEq(vault.balanceOf(appId), FUND - vault.creditsOf(relayer));
        assertEq(vault.balanceOf(appId2), FUND - vault.creditsOf(relayer2));
        _balanceInvariant();
        // sponsor A cannot touch app B and vice versa
        vm.prank(sponsor);
        vm.expectRevert(SponsorVault.NotSponsor.selector);
        vault.withdraw(appId2, 1, payable(sponsor));
        vm.prank(sponsor2);
        vm.expectRevert(SponsorVault.NotSponsor.selector);
        vault.withdraw(appId, 1, payable(sponsor2));
        // app A empties itself; app B keeps being served from its own money only
        uint256 aBal = vault.balanceOf(appId);
        vm.prank(sponsor);
        vault.withdraw(appId, aBal, payable(sponsor));
        (bool a, bytes4 e) = _tryInc(relayer, user, userPk);
        assertFalse(a);
        assertEq(e, SponsorVault.InsufficientFunds.selector);
        uint256 bBefore = vault.balanceOf(appId2);
        QMSForwarder.ForwardRequest memory q2 = _req(user3, _inc());
        q2.appId = appId2;
        (bool ok2,) = _exec(relayer2, q2, _sign(user3Pk, q2));
        assertTrue(ok2);
        assertLt(vault.balanceOf(appId2), bBefore);
        assertEq(vault.balanceOf(appId), 0);
        _balanceInvariant();
    }

    // ------------------------------------------------------------ pausing and funding states

    function test_Pausing_StatesBlockExecutionButNeverTrapCredits() public {
        assertTrue(_relayInc());
        uint256 credits = vault.creditsOf(relayer);
        // sponsor deactivation
        vm.prank(sponsor);
        registry.setActive(appId, false);
        (bool ok, bytes4 e) = _tryInc(relayer, user, userPk);
        assertEq(e, QMSForwarder.InactiveApp.selector);
        vm.prank(sponsor);
        registry.setActive(appId, true);
        // global pause
        vm.prank(owner);
        fwd.pause();
        (ok, e) = _tryInc(relayer, user, userPk);
        assertEq(e, Pausable.EnforcedPause.selector);
        // credits remain claimable and sponsor funds withdrawable while paused
        vm.prank(relayer);
        vault.claimCredits(payable(payout));
        assertEq(payout.balance, credits);
        uint256 bal = vault.balanceOf(appId);
        vm.prank(sponsor);
        vault.withdraw(appId, bal, payable(sponsor));
        vm.prank(owner);
        fwd.unpause();
        (ok, e) = _tryInc(relayer, user, userPk);
        assertEq(e, SponsorVault.InsufficientFunds.selector);
        assertEq(address(vault).balance, 0);
    }

    function test_SponsorTransfer_NewSponsorTakesOverPolicyAndFunds() public {
        address newS = makeAddr("newS");
        vm.prank(sponsor);
        registry.proposeSponsor(appId, newS);
        vm.prank(newS);
        registry.acceptSponsor(appId);
        assertTrue(_relayInc());
        vm.prank(sponsor);
        vm.expectRevert(SponsorVault.NotSponsor.selector);
        vault.withdraw(appId, 1, payable(sponsor));
        vm.prank(sponsor);
        vm.expectRevert(bytes4(SponsorVaultErr.NOT_SPONSOR));
        registry.setRelayer(appId, relayer, false);
        vm.prank(newS);
        registry.setRelayer(appId, relayer, false); // new sponsor can cut off the relayer
        (bool ok, bytes4 e) = _tryInc(relayer, user, userPk);
        assertFalse(ok);
        assertEq(e, QMSForwarder.UnauthorizedRelayer.selector);
    }

    // ------------------------------------------------------------ failed calls, value and accounting

    function test_Accounting_MixedSuccessFailureAndRejectedValueKeepsVaultBalanced() public {
        assertTrue(_relayInc());

        QMSForwarder.ForwardRequest memory q = _req(user, _inc());
        q.gas = 1_000; // Inner out-of-gas failure still consumes its signed nonce and quota.

        (bool ok,) = _exec(relayer, q, _sign(userPk, q));
        assertFalse(ok);

        // Reject non-zero native value before any sponsored execution or nonce consumption.
        q = _req(user, _inc());
        q.value = 2 ether;

        uint256 relayerBalanceBeforeRejected = relayer.balance;
        bytes memory rejectedSig = _sign(userPk, q);

        vm.expectRevert(QMSForwarder.ValueMismatch.selector);
        vm.prank(relayer);
        fwd.execute(q, rejectedSig);

        assertEq(
            relayer.balance,
            relayerBalanceBeforeRejected,
            "rejected value request transfers nothing"
        );

        assertTrue(_relayInc(relayer, user2, user2Pk));

        assertEq(
            fwd.nonces(user),
            2,
            "success and failed inner call consume two user nonces; rejected value does not"
        );
        assertEq(fwd.nonces(user2), 1);
        assertEq(counter.value(), 2);

        _balanceInvariant();
        assertEq(address(fwd).balance, 0);

        vm.prank(relayer);
        vault.claimCredits(payable(relayer));

        assertEq(vault.creditsOf(relayer), 0);
        _balanceInvariant();

        vm.prank(relayer);
        vault.claimCredits(payable(relayer)); // Double claim: no-op.

        _balanceInvariant();
    }

    // ------------------------------------------------------------ fuzz

    function testFuzz_ExecutionsNeverExceedQuotaModel(uint8 appQ, uint8 userQ, uint8 attempts) public {
        _allowRelayers();
        uint128 dTx = uint128(bound(appQ, 1, 6));
        uint128 uTx = uint128(bound(userQ, 0, dTx));
        _quotaPolicy(dTx, uTx == 0 ? 1 : uTx);
        if (uTx == 0) uTx = 1;
        uint256 n = bound(attempts, 0, 14);
        uint256[3] memory pks = [userPk, user2Pk, user3Pk];
        address[3] memory us = [user, user2, user3];
        uint256 appUsed;
        uint256[3] memory userUsed;
        for (uint256 i; i < n; ++i) {
            uint256 w = i % 3;
            bool should = appUsed < dTx && userUsed[w] < uTx;
            (bool ok,) = _tryInc(i % 2 == 0 ? relayer : relayer2, us[w], pks[w]);
            assertEq(ok, should, "execution allowed iff both quotas have room");
            if (ok) {
                ++appUsed;
                ++userUsed[w];
            }
        }
        assertEq(counter.value(), appUsed);
        assertLe(appUsed, dTx);
        _balanceInvariant();
    }

    function testFuzz_DepositExecuteWithdrawConservation(uint96 extra, uint8 runs, uint96 wd) public {
        vm.deal(stranger, extra);
        vm.prank(stranger);
        vault.depositFor{value: extra}(appId);
        uint256 n = bound(runs, 0, 4);
        for (uint256 i; i < n; ++i) assertTrue(_relayInc(relayer, i % 2 == 0 ? user : user2, i % 2 == 0 ? userPk : user2Pk));
        uint256 total = uint256(FUND) + extra;
        assertEq(vault.balanceOf(appId) + vault.creditsOf(relayer), total, "no value created or destroyed");
        uint256 amt = bound(wd, 0, vault.availableOf(appId));
        vm.prank(sponsor);
        vault.withdraw(appId, amt, payable(payout));
        assertEq(payout.balance, amt);
        _balanceInvariant();
        vm.prank(relayer);
        vault.claimCredits(payable(relayer));
        assertEq(address(vault).balance, vault.balanceOf(appId));
        assertEq(payout.balance + relayer.balance + vault.balanceOf(appId), total);
    }
}

library SponsorVaultErr {
    // SponsorRegistry.NotSponsor() selector
    bytes4 internal constant NOT_SPONSOR = bytes4(keccak256("NotSponsor()"));
}
