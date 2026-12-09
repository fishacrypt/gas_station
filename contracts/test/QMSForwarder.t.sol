// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Vm} from "forge-std/Test.sol";
import {QMSBase} from "./Base.t.sol";
import {QMSForwarder} from "../QMSForwarder.sol";
import {QuotaGuard} from "../QuotaGuard.sol";
import {SponsorVault} from "../SponsorVault.sol";
import {SessionManager} from "../SessionManager.sol";
import {GaslessCounter} from "../examples/GaslessCounter.sol";
import {ISponsorRegistry} from "../interfaces/ISponsorRegistry.sol";
import {ISponsorVault} from "../interfaces/ISponsorVault.sol";
import {IQuotaGuard} from "../interfaces/IQuotaGuard.sol";
import {ISessionManager} from "../interfaces/ISessionManager.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

contract QMSForwarderTest is QMSBase {
    function _q() internal view returns (QMSForwarder.ForwardRequest memory) {
        return _req(user, _inc());
    }

    function _expectFail(bytes4 sel, QMSForwarder.ForwardRequest memory q, bytes memory sig) internal {
        vm.expectRevert(sel);
        _exec(relayer, q, sig);
    }

    function _p(uint128 dTx, uint128 uTx, uint128 dGas, uint128 cap) internal {
        _setPolicy(ISponsorRegistry.Policy(dTx, uTx, dGas, cap, 100_000, 100 gwei, 0));
    }

    function _unchanged(uint256 nonceBefore) internal view {
        assertEq(fwd.nonces(user), nonceBefore, "failed tx must not consume nonce");
        (uint256 a,,,) = quota.usage(appId, user, DAY0 / 1 days);
        assertEq(a, 0, "failed tx must not consume quota");
        assertEq(vault.creditsOf(relayer), 0);
        assertEq(vault.reservedOf(appId), 0);
    }

    // ------------------------------------------------------------ deployment

    function test_Deployment_ImmutablesAndDomain() public view {
        assertEq(address(fwd.registry()), address(registry));
        assertEq(address(fwd.vault()), address(vault));
        assertEq(address(fwd.quotaGuard()), address(quota));
        assertEq(address(fwd.sessionManager()), address(sessions));
        assertEq(fwd.owner(), owner);
        assertEq(fwd.GAS_OVERHEAD(), 200_000);
        assertFalse(fwd.paused());
        assertTrue(fwd.DOMAIN_SEPARATOR() != sessions.DOMAIN_SEPARATOR());
    }

    function test_Deployment_RejectsZeroAddresses() public {
        vm.expectRevert(QMSForwarder.InvalidAddress.selector);
        new QMSForwarder(ISponsorRegistry(address(0)), vault, quota, sessions, owner);
        vm.expectRevert(QMSForwarder.InvalidAddress.selector);
        new QMSForwarder(registry, ISponsorVault(address(0)), quota, sessions, owner);
        vm.expectRevert(QMSForwarder.InvalidAddress.selector);
        new QMSForwarder(registry, vault, IQuotaGuard(address(0)), sessions, owner);
        vm.expectRevert(QMSForwarder.InvalidAddress.selector);
        new QMSForwarder(registry, vault, quota, ISessionManager(address(0)), owner);
    }

    // ------------------------------------------------------------ valid sponsored request

    function test_Execute_RecipientSeesOriginalUserAsSender() public {
        QMSForwarder.ForwardRequest memory q = _q();
        bytes memory sig = _sign(userPk, q);
        vm.expectEmit(true, false, false, true, address(counter));
        emit GaslessCounter.ValueChanged(user, 0, 1); // ERC-2771: sender is the user, not relayer/forwarder
        (bool ok,) = _exec(relayer, q, sig);
        assertTrue(ok);
        assertEq(counter.value(), 1);
        assertEq(fwd.nonces(user), 1);
        assertEq(user.balance, 0, "user never needed native funds");
    }

    function test_Execute_SetValueWithArguments() public {
        QMSForwarder.ForwardRequest memory q = _req(user, abi.encodeCall(GaslessCounter.setValue, (777)));
        bytes memory sig = _sign(userPk, q);
        vm.expectEmit(true, false, false, true, address(counter));
        emit GaslessCounter.ValueChanged(user, 0, 777);
        (bool ok,) = _exec(relayer, q, sig);
        assertTrue(ok);
        assertEq(counter.value(), 777);
    }

    function test_Execute_EmitsExecutedRequest() public {
        QMSForwarder.ForwardRequest memory q = _q();
        bytes memory sig = _sign(userPk, q);
        vm.expectEmit(true, true, true, false, address(fwd));
        emit QMSForwarder.ExecutedRequest(appId, user, address(counter), 0, true, 0, 0, relayer);
        _exec(relayer, q, sig);
    }

    function test_Execute_NoncesArePerUserSequential() public {
        assertTrue(_relayInc(relayer, user, userPk));
        assertTrue(_relayInc(relayer, user, userPk));
        assertTrue(_relayInc(relayer, user2, user2Pk));
        assertEq(fwd.nonces(user), 2);
        assertEq(fwd.nonces(user2), 1);
        assertEq(counter.value(), 3);
    }

    // ------------------------------------------------------------ reimbursement accounting

    function test_Reimbursement_CreditsEqualActualCostBelowReserved() public {
        vm.recordLogs();
        assertTrue(_relayInc());
        (bool found, bool success, uint256 gasUsed, uint256 actualCost) = _lastExecuted(vm.getRecordedLogs());
        assertTrue(found);
        assertTrue(success);
        uint256 maxCost = (uint256(GAS) + fwd.GAS_OVERHEAD()) * MAX_FEE;
        assertEq(actualCost, gasUsed * TX_PRICE, "paid at effective gas price, not signed max fee");
        assertGe(gasUsed, fwd.GAS_OVERHEAD());
        assertLe(gasUsed, uint256(GAS) + fwd.GAS_OVERHEAD());
        assertLt(actualCost, maxCost, "credit is actual cost, not the reservation");
        assertEq(vault.creditsOf(relayer), actualCost);
        assertEq(vault.balanceOf(appId), FUND - actualCost);
        assertEq(vault.reservedOf(appId), 0);
        assertEq(address(vault).balance, FUND, "native stays escrowed until claimed");
        // quota spend bucket holds actual spend (the unused reservation was refunded)
        (,,, uint256 spent) = quota.usage(appId, user, DAY0 / 1 days);
        assertEq(spent, actualCost);
        // relayer can cash out exactly the credit
        vm.prank(relayer);
        vault.claimCredits(payable(payout));
        assertEq(payout.balance, actualCost);
        assertEq(address(vault).balance, FUND - actualCost);
    }

    function test_Reimbursement_AccumulatesAcrossRequestsAndRelayers() public {
        vm.prank(sponsor);
        registry.setRelayer(appId, relayer2, true);
        assertTrue(_relayInc(relayer, user, userPk));
        assertTrue(_relayInc(relayer2, user2, user2Pk));
        assertTrue(_relayInc(relayer, user, userPk));
        assertGt(vault.creditsOf(relayer), vault.creditsOf(relayer2));
        assertEq(address(vault).balance, _liabilities(_rels()));
        assertEq(vault.balanceOf(appId) + vault.creditsOf(relayer) + vault.creditsOf(relayer2), FUND);
    }

    function test_Reimbursement_UsesSignedMaxFeeWhenBelowTxGasPrice() public {
        // effective price = min(tx.gasprice, maxFeePerGas); tx.gasprice must be <= maxFeePerGas, so equal here
        vm.txGasPrice(MAX_FEE);
        vm.recordLogs();
        assertTrue(_relayInc());
        (,, uint256 gasUsed, uint256 actualCost) = _lastExecuted(vm.getRecordedLogs());
        assertEq(actualCost, gasUsed * MAX_FEE);
        assertEq(vault.creditsOf(relayer), actualCost);
    }

    // ------------------------------------------------------------ signature / replay / nonce / expiry

    function test_Revert_GarbageSignature() public {
        QMSForwarder.ForwardRequest memory q = _q();
        vm.expectRevert();
        _exec(relayer, q, hex"1234");
        vm.expectRevert();
        _exec(relayer, q, new bytes(65));
        _unchanged(0);
    }

    function test_Revert_SignatureFromWrongKey() public {
        QMSForwarder.ForwardRequest memory q = _q();
        bytes memory sig = _sign(user2Pk, q); // not the user and not a session key of the user
        _expectFail(SessionManager.InvalidSession.selector, q, sig);
        _unchanged(0);
        assertEq(counter.value(), 0);
    }

    function test_Revert_TamperedRequestFields() public {
        QMSForwarder.ForwardRequest memory q = _q();
        bytes memory sig = _sign(userPk, q);
        q.gas = GAS + 1;
        _expectFail(SessionManager.InvalidSession.selector, q, sig);
        q = _q();
        sig = _sign(userPk, q);
        q.data = abi.encodeCall(GaslessCounter.setValue, (5));
        _expectFail(SessionManager.InvalidSession.selector, q, sig);
        q = _q();
        sig = _sign(userPk, q);
        q.maxFeePerGas = MAX_FEE - 1;
        _expectFail(SessionManager.InvalidSession.selector, q, sig);
        q = _q();
        sig = _sign(userPk, q);
        q.appId = appId + 5;
        vm.expectRevert(); // unknown/inactive app
        _exec(relayer, q, sig);
        _unchanged(0);
    }

    function test_Revert_SignatureForDifferentFrom() public {
        // user2 signs a request that claims to be from `user`
        QMSForwarder.ForwardRequest memory q = _req(user, _inc());
        bytes memory sig = _sign(user2Pk, q);
        _expectFail(SessionManager.InvalidSession.selector, q, sig);
    }

    function test_Revert_ReplayedRequest() public {
        QMSForwarder.ForwardRequest memory q = _q();
        bytes memory sig = _sign(userPk, q);
        _exec(relayer, q, sig);
        _expectFail(QMSForwarder.InvalidNonce.selector, q, sig);
        vm.prank(sponsor);
        registry.setRelayer(appId, relayer2, true);
        vm.expectRevert(QMSForwarder.InvalidNonce.selector);
        _exec(relayer2, q, sig); // a different relayer cannot replay either
        assertEq(counter.value(), 1);
    }

    function test_Revert_WrongNonce() public {
        QMSForwarder.ForwardRequest memory q = _q();
        q.nonce = 1; // future nonce
        _expectFail(QMSForwarder.InvalidNonce.selector, q, _sign(userPk, q));
        _relayInc();
        q.nonce = 0; // past nonce
        _expectFail(QMSForwarder.InvalidNonce.selector, q, _sign(userPk, q));
        assertEq(fwd.nonces(user), 1);
    }

    function test_Revert_ExpiredRequest_BoundaryInclusive() public {
        QMSForwarder.ForwardRequest memory q = _q();
        q.deadline = uint48(block.timestamp - 1);
        _expectFail(QMSForwarder.RequestExpired.selector, q, _sign(userPk, q));
        q.deadline = uint48(block.timestamp); // deadline == now is still valid
        (bool ok,) = _exec(relayer, q, _sign(userPk, q));
        assertTrue(ok);
        q = _q();
        vm.warp(block.timestamp + 1 hours + 1);
        _expectFail(QMSForwarder.RequestExpired.selector, q, _sign(userPk, q));
    }

    function test_Revert_ZeroFromAddress() public {
        QMSForwarder.ForwardRequest memory q = _req(address(0), _inc());
        _expectFail(QMSForwarder.InvalidSigner.selector, q, _sign(userPk, q));
    }

    // ------------------------------------------------------------ authorization

    function test_Revert_UnauthorizedRelayer() public {
        QMSForwarder.ForwardRequest memory q = _q();
        bytes memory sig = _sign(userPk, q);
        vm.expectRevert(QMSForwarder.UnauthorizedRelayer.selector);
        _exec(stranger, q, sig);
        vm.expectRevert(QMSForwarder.UnauthorizedRelayer.selector);
        _exec(user, q, sig); // the user themself is not a relayer
        _setupApp2();
        vm.expectRevert(QMSForwarder.UnauthorizedRelayer.selector);
        _exec(relayer2, q, sig); // relayer of ANOTHER app
        vm.prank(sponsor);
        registry.setRelayer(appId, relayer, false); // revoked relayer
        vm.expectRevert(QMSForwarder.UnauthorizedRelayer.selector);
        _exec(relayer, q, sig);
        _unchanged(0);
    }

    function test_Revert_UnauthorizedTarget() public {
        QMSForwarder.ForwardRequest memory q = _q();
        q.to = address(counter2); // not allowlisted
        _expectFail(QMSForwarder.CallNotAllowed.selector, q, _sign(userPk, q));
        q.to = makeAddr("randomEoa");
        _expectFail(QMSForwarder.CallNotAllowed.selector, q, _sign(userPk, q));
    }

    function test_Revert_UnauthorizedSelector() public {
        QMSForwarder.ForwardRequest memory q = _req(user, abi.encodeWithSignature("value()"));
        _expectFail(QMSForwarder.CallNotAllowed.selector, q, _sign(userPk, q));
        q = _req(user, hex"deadbeef");
        _expectFail(QMSForwarder.CallNotAllowed.selector, q, _sign(userPk, q));
        vm.prank(sponsor);
        registry.setSelector(appId, address(counter), GaslessCounter.setValue.selector, false);
        q = _req(user, abi.encodeCall(GaslessCounter.setValue, (1)));
        _expectFail(QMSForwarder.CallNotAllowed.selector, q, _sign(userPk, q));
    }

    function test_Revert_ShortCalldataRejected() public {
        QMSForwarder.ForwardRequest memory q = _req(user, hex"");
        _expectFail(QMSForwarder.CallNotAllowed.selector, q, _sign(userPk, q));
        q = _req(user, hex"aabbcc");
        _expectFail(QMSForwarder.CallNotAllowed.selector, q, _sign(userPk, q));
    }

    function test_Revert_ProtocolContractTargetsBlocked() public {
        address[5] memory targets =
            [address(registry), address(vault), address(quota), address(sessions), address(fwd)];
        for (uint256 i; i < targets.length; ++i) {
            // Sponsor does everything it can to allowlist the protocol contract (registry itself is refused).
            vm.startPrank(sponsor);
            if (targets[i] != address(registry)) {
                registry.setTarget(appId, targets[i], true);
                registry.setSelector(appId, targets[i], bytes4(0x12345678), true);
            }
            vm.stopPrank();
            QMSForwarder.ForwardRequest memory q = _req(user, abi.encodeWithSelector(bytes4(0x12345678)));
            q.to = targets[i];
            _expectFail(QMSForwarder.CallNotAllowed.selector, q, _sign(userPk, q));
        }
        // e.g. cannot make forwarder drain the vault via withdraw / claim
        QMSForwarder.ForwardRequest memory w =
            _req(user, abi.encodeCall(SponsorVault.claimCredits, (payable(user))));
        w.to = address(vault);
        vm.prank(sponsor);
        registry.setSelector(appId, address(vault), SponsorVault.claimCredits.selector, true);
        _expectFail(QMSForwarder.CallNotAllowed.selector, w, _sign(userPk, w));
    }

    function test_Revert_ZeroAddressTarget() public {
        QMSForwarder.ForwardRequest memory q = _q();
        q.to = address(0);
        _expectFail(QMSForwarder.CallNotAllowed.selector, q, _sign(userPk, q));
    }

    // ------------------------------------------------------------ fee / gas / value caps

    function test_Revert_FeeCaps() public {
        QMSForwarder.ForwardRequest memory q = _q();
        q.maxFeePerGas = 100 gwei + 1; // above policy maxFeePerGas
        _expectFail(QMSForwarder.InvalidFee.selector, q, _sign(userPk, q));
        q.maxFeePerGas = 0;
        _expectFail(QMSForwarder.InvalidFee.selector, q, _sign(userPk, q));
        q.maxFeePerGas = TX_PRICE - 1; // below actual tx gas price
        _expectFail(QMSForwarder.InvalidFee.selector, q, _sign(userPk, q));
        q.maxFeePerGas = 100 gwei; // exactly at the cap is fine
        vm.txGasPrice(100 gwei);
        (bool ok,) = _exec(relayer, q, _sign(userPk, q));
        assertTrue(ok);
    }

    function test_Revert_TxGasPriceAboveSignedMaxFee() public {
        QMSForwarder.ForwardRequest memory q = _q();
        bytes memory sig = _sign(userPk, q);
        vm.txGasPrice(MAX_FEE + 1);
        _expectFail(QMSForwarder.InvalidFee.selector, q, sig);
    }

    function test_Revert_GasCaps() public {
        QMSForwarder.ForwardRequest memory q = _q();
        q.gas = 300_001; // policy maxGasPerTx = 300_000
        _expectFail(QMSForwarder.InvalidGasLimit.selector, q, _sign(userPk, q));
        q.gas = 0;
        _expectFail(QMSForwarder.InvalidGasLimit.selector, q, _sign(userPk, q));
        q.gas = 300_000; // boundary accepted
        (bool ok,) = _exec(relayer, q, _sign(userPk, q));
        assertTrue(ok);
    }

    function test_Revert_ValueMismatch() public {
        QMSForwarder.ForwardRequest memory q = _q();
        q.value = 1;
        _expectFail(QMSForwarder.ValueMismatch.selector, q, _sign(userPk, q));
        assertEq(fwd.nonces(user), 0, "rejected value request must not consume nonce");
        assertEq(counter.value(), 0, "rejected value request must not execute target");
        assertEq(address(fwd).balance, 0, "forwarder never receives call value");
        assertEq(vault.creditsOf(relayer), 0, "rejected request earns no reimbursement");
    }

    function test_Verify_ReturnsFalseForNonZeroValue() public {
        QMSForwarder.ForwardRequest memory q = _q();
        q.value = 1;
        assertFalse(fwd.verify(q, _sign(userPk, q)));
    }

    function test_Revert_InsufficientGasSuppliedByRelayer() public {
        QMSForwarder.ForwardRequest memory q = _q();
        q.gas = 300_000;
        bytes memory sig = _sign(userPk, q);
        vm.prank(relayer);
        vm.expectRevert(); // relayer cannot starve the inner call (InsufficientGas / out of gas)
        fwd.execute{gas: 150_000}(q, sig);
        _unchanged(0);
        assertEq(counter.value(), 0);
    }

    // ------------------------------------------------------------ quotas enforced even for an authorized relayer

    function test_Quota_AppDailyTxQuotaExhausted() public {
        _p(2, 2, 2_000_000, 10 ether);
        assertTrue(_relayInc(relayer, user, userPk));
        assertTrue(_relayInc(relayer, user2, user2Pk));
        QMSForwarder.ForwardRequest memory q = _req(user3, _inc());
        _expectFail(QuotaGuard.AppTxQuotaExceeded.selector, q, _sign(user3Pk, q));
        assertEq(counter.value(), 2);
    }

    function test_Quota_PerUserDailyTxQuotaExhausted() public {
        _p(10, 2, 2_000_000, 10 ether);
        assertTrue(_relayInc(relayer, user, userPk));
        assertTrue(_relayInc(relayer, user, userPk));
        QMSForwarder.ForwardRequest memory q = _q();
        _expectFail(QuotaGuard.UserTxQuotaExceeded.selector, q, _sign(userPk, q));
        assertTrue(_relayInc(relayer, user2, user2Pk), "other users keep their own allowance");
    }

    function test_Quota_GasUnitsChargedAtSignedGasLimit() public {
        _setPolicy(ISponsorRegistry.Policy(10, 10, 250_000, 10 ether, 250_000, 100 gwei, 0));
        assertTrue(_relayInc()); // actual use is far below 100k, but 100k is charged
        (,, uint256 g,) = quota.usage(appId, user, DAY0 / 1 days);
        assertEq(g, GAS);
        assertTrue(_relayInc());
        QMSForwarder.ForwardRequest memory q = _q();
        _expectFail(QuotaGuard.AppGasQuotaExceeded.selector, q, _sign(userPk, q));
        q.gas = 50_000; // exactly the remaining units
        (bool ok,) = _exec(relayer, q, _sign(userPk, q));
        assertTrue(ok);
        (,, g,) = quota.usage(appId, user, DAY0 / 1 days);
        assertEq(g, 250_000);
    }

    function test_Quota_ReimbursementCap_SingleReservationTooBig() public {
        _p(10, 10, 2_000_000, 0.008 ether); // reservation is (100k+200k)*50gwei = 0.015 ether
        QMSForwarder.ForwardRequest memory q = _q();
        _expectFail(QuotaGuard.AppSpendQuotaExceeded.selector, q, _sign(userPk, q));
        q.maxFeePerGas = 20 gwei; // (300k * 20 gwei) = 0.006 ether fits
        vm.txGasPrice(10 gwei);
        (bool ok,) = _exec(relayer, q, _sign(userPk, q));
        assertTrue(ok);
    }

    function test_Quota_ReimbursementCap_AccumulatedSpendNeverExceedsCap() public {
        uint128 cap = 0.03 ether;
        _p(100, 100, 20_000_000, cap);
        uint256 okCount;
        bool blocked;
        for (uint256 i; i < 30; ++i) {
            QMSForwarder.ForwardRequest memory q = _q();
            bytes memory sig = _sign(userPk, q);
            vm.prank(relayer);
            try fwd.execute(q, sig) {
                ++okCount;
            } catch (bytes memory err) {
                assertEq(bytes4(err), QuotaGuard.AppSpendQuotaExceeded.selector);
                blocked = true;
                break;
            }
        }
        assertTrue(blocked, "cap must eventually block");
        assertGe(okCount, 1);
        assertLe(vault.creditsOf(relayer), cap, "reimbursed total within daily cap");
        (,,, uint256 spent) = quota.usage(appId, user, DAY0 / 1 days);
        assertEq(spent, vault.creditsOf(relayer));
    }

    function test_Quota_UtcDayRolloverResetsQuotas() public {
        _p(2, 1, 2_000_000, 10 ether);
        assertTrue(_relayInc(relayer, user, userPk));
        QMSForwarder.ForwardRequest memory q = _q();
        _expectFail(QuotaGuard.UserTxQuotaExceeded.selector, q, _sign(userPk, q));
        assertTrue(_relayInc(relayer, user2, user2Pk));
        q = _req(user3, _inc());
        _expectFail(QuotaGuard.AppTxQuotaExceeded.selector, q, _sign(user3Pk, q));

        vm.warp(DAY0 + 1 days - 1);
        q = _req(user3, _inc());
        _expectFail(QuotaGuard.AppTxQuotaExceeded.selector, q, _sign(user3Pk, q)); // same UTC day

        vm.warp(DAY0 + 1 days);
        assertTrue(_relayInc(relayer, user, userPk));
        assertTrue(_relayInc(relayer, user2, user2Pk));
        (uint256 a,,,) = quota.usage(appId, user, DAY0 / 1 days + 1);
        assertEq(a, 2);
    }

    // ------------------------------------------------------------ funds

    function test_Revert_InsufficientSponsorFunds_AtomicRollback() public {
        vm.prank(sponsor);
        vault.withdraw(appId, FUND - 0.001 ether, payable(payout)); // below 0.008 reservation
        QMSForwarder.ForwardRequest memory q = _q();
        _expectFail(SponsorVault.InsufficientFunds.selector, q, _sign(userPk, q));
        _unchanged(0);
        assertEq(vault.balanceOf(appId), 0.001 ether);
    }

    function test_Revert_NoFundsAtAll() public {
        vm.prank(sponsor);
        vault.withdraw(appId, FUND, payable(payout));
        QMSForwarder.ForwardRequest memory q = _q();
        _expectFail(SponsorVault.InsufficientFunds.selector, q, _sign(userPk, q));
        // top-up by anyone restores service
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        vault.depositFor{value: 1 ether}(appId);
        assertTrue(_relayInc());
    }

    // ------------------------------------------------------------ paused sponsorship

    function test_Paused_InactiveApp() public {
        vm.prank(sponsor);
        registry.setActive(appId, false);
        QMSForwarder.ForwardRequest memory q = _q();
        _expectFail(QMSForwarder.InactiveApp.selector, q, _sign(userPk, q));
        vm.prank(sponsor);
        registry.setActive(appId, true);
        assertTrue(_relayInc());
    }

    function test_Paused_ExpiredPolicy() public {
        ISponsorRegistry.Policy memory p = _policy();
        p.expiry = uint64(block.timestamp + 100);
        _setPolicy(p);
        assertTrue(_relayInc());
        vm.warp(block.timestamp + 100);
        QMSForwarder.ForwardRequest memory q = _q();
        _expectFail(QMSForwarder.InactiveApp.selector, q, _sign(userPk, q));
    }

    function test_Paused_UnknownApp() public {
        QMSForwarder.ForwardRequest memory q = _q();
        q.appId = 999;
        _expectFail(QMSForwarder.InactiveApp.selector, q, _sign(userPk, q));
    }

    function test_Paused_GlobalPauseByOwnerOnly() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        fwd.pause();
        vm.prank(owner);
        fwd.pause();
        assertTrue(fwd.paused());
        QMSForwarder.ForwardRequest memory q = _q();
        _expectFail(Pausable.EnforcedPause.selector, q, _sign(userPk, q));
        vm.prank(relayer);
        assertFalse(fwd.verify(q, _sign(userPk, q)), "preflight reports paused");
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        fwd.unpause();
        vm.prank(owner);
        fwd.unpause();
        assertTrue(_relayInc());
    }

    // ------------------------------------------------------------ isolation between apps

    function test_Isolation_AppAFundsNeverSpentByAppB() public {
        _setupApp2();
        QMSForwarder.ForwardRequest memory q = _q();
        q.appId = appId2;
        (bool ok,) = _exec(relayer2, q, _sign(userPk, q));
        assertTrue(ok);
        assertEq(vault.balanceOf(appId), FUND, "app A untouched by app B execution");
        assertLt(vault.balanceOf(appId2), FUND);
        assertEq(vault.creditsOf(relayer2), FUND - vault.balanceOf(appId2));
        assertEq(vault.creditsOf(relayer), 0);
        // and the reverse
        assertTrue(_relayInc());
        assertLt(vault.balanceOf(appId), FUND);
        assertEq(vault.balanceOf(appId2), FUND - vault.creditsOf(relayer2));
    }

    function test_Isolation_EmptyAppADoesNotBorrowFromAppB() public {
        _setupApp2();
        vm.prank(sponsor);
        vault.withdraw(appId, FUND, payable(payout));
        QMSForwarder.ForwardRequest memory q = _q();
        _expectFail(SponsorVault.InsufficientFunds.selector, q, _sign(userPk, q));
        assertEq(vault.balanceOf(appId2), FUND);
        assertEq(address(vault).balance, FUND);
    }

    function test_Isolation_RelayerOfAppANotAcceptedForAppB() public {
        _setupApp2();
        QMSForwarder.ForwardRequest memory q = _q();
        q.appId = appId2;
        _expectFail(QMSForwarder.UnauthorizedRelayer.selector, q, _sign(userPk, q));
    }

    function test_Isolation_QuotasPerAppAndAllowlistPerApp() public {
        _setupApp2();
        _p(1, 1, 2_000_000, 10 ether);
        assertTrue(_relayInc());
        QMSForwarder.ForwardRequest memory q = _req(user2, _inc());
        _expectFail(QuotaGuard.AppTxQuotaExceeded.selector, q, _sign(user2Pk, q));
        q.appId = appId2; // app B has its own untouched quota
        (bool ok,) = _exec(relayer2, q, _sign(user2Pk, q));
        assertTrue(ok);
    }

    // ------------------------------------------------------------ failed inner call

    function test_FailedInnerCall_ConsumesNonceQuotaAndCreditsRelayer() public {
        QMSForwarder.ForwardRequest memory q = _q();
        q.gas = 1_000; // far too little for an SSTORE: inner call fails
        bytes memory sig = _sign(userPk, q);
        vm.recordLogs();
        (bool ok,) = _exec(relayer, q, sig);
        assertFalse(ok, "inner failure reported, outer tx succeeds");
        (bool found, bool success,, uint256 actualCost) = _lastExecuted(vm.getRecordedLogs());
        assertTrue(found);
        assertFalse(success);
        assertEq(counter.value(), 0);
        assertEq(fwd.nonces(user), 1, "nonce consumed");
        (uint256 a, uint256 u, uint256 g,) = quota.usage(appId, user, DAY0 / 1 days);
        assertEq(a, 1);
        assertEq(u, 1);
        assertEq(g, 1_000, "gas units charged at signed limit");
        assertEq(vault.creditsOf(relayer), actualCost);
        assertGt(actualCost, 0);
        assertEq(vault.reservedOf(appId), 0);
        // the failed request cannot be replayed
        _expectFail(QMSForwarder.InvalidNonce.selector, q, sig);
    }

    function test_NonZeroRequestValueRejectedBeforeExecution() public {
        QMSForwarder.ForwardRequest memory q = _q();
        q.value = 1 ether;
        uint256 relayerBalanceBefore = relayer.balance;
        _expectFail(QMSForwarder.ValueMismatch.selector, q, _sign(userPk, q));
        assertEq(relayer.balance, relayerBalanceBefore, "rejected request has no value transfer");
        assertEq(address(fwd).balance, 0, "forwarder never retains call value");
        assertEq(address(counter).balance, 0);
        assertEq(fwd.nonces(user), 0, "rejection does not consume nonce");
        assertEq(vault.creditsOf(relayer), 0, "rejected request earns no reimbursement");
        assertEq(vault.reservedOf(appId), 0);
        assertEq(address(vault).balance, FUND, "sponsor escrow is unchanged");
    }

    // ------------------------------------------------------------ verify() preflight

    function test_Verify_TrueForValidAndFalseForEachDefect() public {
        QMSForwarder.ForwardRequest memory q = _q();
        bytes memory sig = _sign(userPk, q);
        vm.prank(relayer);
        assertTrue(fwd.verify(q, sig));
        vm.prank(stranger);
        assertFalse(fwd.verify(q, sig), "caller-relative: not a relayer");
        vm.prank(relayer);
        assertFalse(fwd.verify(q, _sign(user2Pk, q)), "wrong signer");
        QMSForwarder.ForwardRequest memory bad = _q();
        bad.nonce = 3;
        vm.prank(relayer);
        assertFalse(fwd.verify(bad, _sign(userPk, bad)), "wrong nonce");
        bad = _q();
        bad.to = address(counter2);
        vm.prank(relayer);
        assertFalse(fwd.verify(bad, _sign(userPk, bad)), "target not allowed");
        bad = _q();
        bad.gas = 300_001;
        vm.prank(relayer);
        assertFalse(fwd.verify(bad, _sign(userPk, bad)), "gas cap");
        bad = _q();
        bad.deadline = uint48(block.timestamp - 1);
        vm.prank(relayer);
        assertFalse(fwd.verify(bad, _sign(userPk, bad)), "expired");
        vm.prank(relayer);
        assertFalse(fwd.verify(q, hex"00"), "garbage signature");
    }

    // ------------------------------------------------------------ fuzz

    function testFuzz_QuotaChargedAtSignedGasAndCreditsBounded(uint256 gasSel) public {
        uint64 gas_ = uint64(bound(gasSel, 1, 300_000));
        QMSForwarder.ForwardRequest memory q = _q();
        q.gas = gas_;
        (bool ok,) = _exec(relayer, q, _sign(userPk, q));
        ok; // success depends on the (possibly tiny) gas limit; accounting must hold either way
        (uint256 a,, uint256 g,) = quota.usage(appId, user, DAY0 / 1 days);
        assertEq(a, 1);
        assertEq(g, gas_, "charged at signed gas limit");
        uint256 credits = vault.creditsOf(relayer);
        assertLe(credits, (uint256(gas_) + fwd.GAS_OVERHEAD()) * MAX_FEE, "credits <= reserved");
        assertLe(credits, (uint256(gas_) + fwd.GAS_OVERHEAD()) * TX_PRICE, "credits <= signed gas + overhead at tx price");
        assertEq(vault.balanceOf(appId) + credits, FUND);
        assertEq(vault.reservedOf(appId), 0);
        assertEq(address(vault).balance, FUND);
    }

    function testFuzz_NonceMustMatchExactly(uint256 nonce_) public {
        vm.assume(nonce_ != 0 && nonce_ != type(uint256).max);
        QMSForwarder.ForwardRequest memory q = _q();
        q.nonce = nonce_;
        _expectFail(QMSForwarder.InvalidNonce.selector, q, _sign(userPk, q));
    }
}
