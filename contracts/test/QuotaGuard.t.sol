// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {QMSBase} from "./Base.t.sol";
import {QuotaGuard} from "../QuotaGuard.sol";
import {ISponsorRegistry} from "../interfaces/ISponsorRegistry.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

contract QuotaGuardTest is QMSBase {
    uint256 internal day;

    function setUp() public override {
        super.setUp();
        day = block.timestamp / 1 days;
    }

    function _pol(uint128 dTx, uint128 uTx, uint128 dGas, uint128 cap)
        internal
        pure
        returns (ISponsorRegistry.Policy memory p)
    {
        p = ISponsorRegistry.Policy(dTx, uTx, dGas, cap, 100_000, 100 gwei, 0);
    }

    function _consume(address u, uint256 gasLimit, uint256 maxCost) internal returns (uint256) {
        vm.prank(address(fwd));
        return quota.consume(appId, u, gasLimit, maxCost);
    }

    // ------------------------------------------------------------ wiring

    function test_Wiring_ConsumerSetOnceAndImmutableRegistry() public {
        assertEq(quota.consumer(), address(fwd));
        assertEq(address(quota.registry()), address(registry));
        assertEq(quota.owner(), owner);
        vm.prank(owner);
        vm.expectRevert(QuotaGuard.AlreadyWired.selector);
        quota.setConsumer(address(counter));
    }

    function test_Wiring_Validation() public {
        QuotaGuard q = new QuotaGuard(registry, owner);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        q.setConsumer(address(fwd));
        vm.startPrank(owner);
        vm.expectRevert(QuotaGuard.InvalidAddress.selector);
        q.setConsumer(address(0));
        vm.expectRevert(QuotaGuard.InvalidAddress.selector);
        q.setConsumer(makeAddr("eoa"));
        vm.stopPrank();
        vm.expectRevert(QuotaGuard.InvalidAddress.selector);
        new QuotaGuard(ISponsorRegistry(address(0)), owner);
    }

    function test_OnlyConsumerCanConsumeOrRefund() public {
        vm.startPrank(stranger);
        vm.expectRevert(QuotaGuard.OnlyConsumer.selector);
        quota.consume(appId, user, 1, 1);
        vm.expectRevert(QuotaGuard.OnlyConsumer.selector);
        quota.refundSpend(appId, day, 0);
        vm.stopPrank();
        // not even the owner or a relayer
        vm.prank(owner);
        vm.expectRevert(QuotaGuard.OnlyConsumer.selector);
        quota.consume(appId, user, 1, 1);
        vm.prank(relayer);
        vm.expectRevert(QuotaGuard.OnlyConsumer.selector);
        quota.consume(appId, user, 1, 1);
    }

    // ------------------------------------------------------------ consume

    function test_Consume_ChargesAllFourBucketsAndEmits() public {
        vm.expectEmit(true, true, true, true, address(quota));
        emit QuotaGuard.QuotaConsumed(appId, user, day, 120_000, 3 ether);
        uint256 d = _consume(user, 120_000, 3 ether);
        assertEq(d, day);
        (uint256 a, uint256 u, uint256 g, uint256 s) = quota.usage(appId, user, day);
        assertEq(a, 1);
        assertEq(u, 1);
        assertEq(g, 120_000);
        assertEq(s, 3 ether);
        (a, u, g, s) = quota.usage(appId, user2, day);
        assertEq(u, 0, "other user's counter untouched");
        assertEq(a, 1, "app counter shared");
    }

    function test_Remaining_ReportsPolicyMinusUsage() public {
        _consume(user, 100_000, 1 ether);
        (uint256 a, uint256 u, uint256 g, uint256 s) = quota.remaining(appId, user);
        assertEq(a, 9);
        assertEq(u, 4);
        assertEq(g, 2_000_000 - 100_000);
        assertEq(s, 9 ether);
        (a, u, g, s) = quota.remaining(appId, user2);
        assertEq(a, 9);
        assertEq(u, 5);
    }

    function test_AppTxQuotaExhausted() public {
        _setPolicy(_pol(3, 3, 1_000_000, 100 ether));
        _consume(user, 1, 1);
        _consume(user2, 1, 1);
        _consume(user3, 1, 1);
        vm.prank(address(fwd));
        vm.expectRevert(QuotaGuard.AppTxQuotaExceeded.selector);
        quota.consume(appId, makeAddr("fourth"), 1, 1);
    }

    function test_UserTxQuotaExhausted_OtherUsersUnaffected() public {
        _setPolicy(_pol(10, 2, 1_000_000, 100 ether));
        _consume(user, 1, 1);
        _consume(user, 1, 1);
        vm.prank(address(fwd));
        vm.expectRevert(QuotaGuard.UserTxQuotaExceeded.selector);
        quota.consume(appId, user, 1, 1);
        _consume(user2, 1, 1); // still fine
    }

    function test_ZeroPerUserQuota_BlocksEveryone() public {
        _setPolicy(_pol(10, 0, 1_000_000, 100 ether));
        vm.prank(address(fwd));
        vm.expectRevert(QuotaGuard.UserTxQuotaExceeded.selector);
        quota.consume(appId, user, 1, 1);
    }

    function test_GasQuotaExhausted_ExactBoundary() public {
        _setPolicy(_pol(10, 10, 250_000, 100 ether));
        _consume(user, 100_000, 1);
        _consume(user, 150_000, 1); // exactly fills the quota
        vm.prank(address(fwd));
        vm.expectRevert(QuotaGuard.AppGasQuotaExceeded.selector);
        quota.consume(appId, user, 1, 1);
        (, , uint256 g,) = quota.usage(appId, user, day);
        assertEq(g, 250_000);
    }

    function test_GasQuota_SingleRequestLargerThanRemainingRejected() public {
        _setPolicy(_pol(10, 10, 250_000, 100 ether));
        _consume(user, 200_000, 1);
        vm.prank(address(fwd));
        vm.expectRevert(QuotaGuard.AppGasQuotaExceeded.selector);
        quota.consume(appId, user2, 50_001, 1);
        _consume(user2, 50_000, 1);
    }

    function test_SpendCapExhausted_AndRefundFreesCapacity() public {
        _setPolicy(_pol(10, 10, 1_000_000, 10 ether));
        _consume(user, 1, 6 ether);
        vm.prank(address(fwd));
        vm.expectRevert(QuotaGuard.AppSpendQuotaExceeded.selector);
        quota.consume(appId, user2, 1, 4 ether + 1);
        _consume(user2, 1, 4 ether); // exact fill
        vm.expectEmit(true, true, false, true, address(quota));
        emit QuotaGuard.SpendRefunded(appId, day, 5 ether);
        vm.prank(address(fwd));
        quota.refundSpend(appId, day, 5 ether);
        (,,, uint256 s) = quota.usage(appId, user, day);
        assertEq(s, 5 ether);
        _consume(user3, 1, 5 ether);
    }

    function test_RevertRefund_MoreThanSpent() public {
        _consume(user, 1, 1 ether);
        vm.prank(address(fwd));
        vm.expectRevert(QuotaGuard.InvalidRefund.selector);
        quota.refundSpend(appId, day, 1 ether + 1);
        vm.prank(address(fwd));
        vm.expectRevert(QuotaGuard.InvalidRefund.selector);
        quota.refundSpend(appId, day + 1, 1);
    }

    function test_QuotasAreIsolatedPerApp() public {
        _setupApp2();
        _setPolicy(_pol(1, 1, 1_000_000, 100 ether));
        _consume(user, 1, 1);
        vm.prank(address(fwd));
        vm.expectRevert(QuotaGuard.AppTxQuotaExceeded.selector);
        quota.consume(appId, user, 1, 1);
        // app 2 has an untouched bucket (and its own policy)
        vm.prank(address(fwd));
        quota.consume(appId2, user, 1, 1);
        (uint256 a1,,,) = quota.usage(appId, user, day);
        (uint256 a2,,,) = quota.usage(appId2, user, day);
        assertEq(a1, 1);
        assertEq(a2, 1);
    }

    function test_RevertConsume_UnknownApp() public {
        vm.prank(address(fwd));
        vm.expectRevert();
        quota.consume(999, user, 1, 1);
    }

    // ------------------------------------------------------------ UTC day rollover

    function test_DayRollover_ResetsAllBuckets() public {
        _setPolicy(_pol(2, 1, 200_000, 2 ether));
        _consume(user, 200_000, 2 ether);
        vm.prank(address(fwd));
        vm.expectRevert(QuotaGuard.AppGasQuotaExceeded.selector);
        quota.consume(appId, user2, 1, 1);
        vm.expectRevert(); // user quota hit first
        _consume(user, 1, 1);

        vm.warp(DAY0 + 1 days - 1); // last second of the UTC day: still the same bucket
        vm.prank(address(fwd));
        vm.expectRevert(QuotaGuard.UserTxQuotaExceeded.selector);
        quota.consume(appId, user, 1, 1);

        vm.warp(DAY0 + 1 days); // first second of next UTC day
        uint256 d = _consume(user, 200_000, 2 ether);
        assertEq(d, day + 1);
        (uint256 a, uint256 u, uint256 g, uint256 s) = quota.usage(appId, user, day + 1);
        assertEq(a, 1);
        assertEq(u, 1);
        assertEq(g, 200_000);
        assertEq(s, 2 ether);
        // yesterday's usage is preserved for accounting
        (a,, g,) = quota.usage(appId, user, day);
        assertEq(a, 1);
        assertEq(g, 200_000);
    }

    function test_Remaining_ResetsOnNewDay() public {
        _consume(user, 100_000, 1 ether);
        vm.warp(block.timestamp + 1 days);
        (uint256 a, uint256 u, uint256 g, uint256 s) = quota.remaining(appId, user);
        assertEq(a, 10);
        assertEq(u, 5);
        assertEq(g, 2_000_000);
        assertEq(s, 10 ether);
    }

    function test_LoweringPolicyBelowUsage_BlocksWithoutUnderflow() public {
        _consume(user, 200_000, 5 ether);
        _setPolicy(_pol(10, 5, 100_000, 1 ether)); // limits now below what is already used
        (,, uint256 g, uint256 s) = quota.remaining(appId, user);
        assertEq(g, 0);
        assertEq(s, 0);
        vm.prank(address(fwd));
        vm.expectRevert(QuotaGuard.AppGasQuotaExceeded.selector);
        quota.consume(appId, user, 0, 0);
        _setPolicy(_pol(10, 5, 100_000, 100 ether));
        vm.prank(address(fwd));
        vm.expectRevert(QuotaGuard.AppGasQuotaExceeded.selector);
        quota.consume(appId, user, 0, 0);
    }

    // ------------------------------------------------------------ fuzz

    function testFuzz_ConsumeMatchesReferenceModel(uint256 seed) public {
        _setPolicy(_pol(8, 3, 500_000, 1 ether));
        address[3] memory us = [user, user2, user3];
        uint256 appTx;
        uint256 gasUsed;
        uint256 spent;
        uint256[3] memory userTx;
        for (uint256 i; i < 14; ++i) {
            uint256 h = uint256(keccak256(abi.encode(seed, i)));
            uint256 who = h % 3;
            uint256 g = bound(h >> 8, 0, 200_000);
            uint256 c = bound(h >> 64, 0, 0.4 ether);
            bool should = appTx < 8 && userTx[who] < 3 && g <= 500_000 - gasUsed && c <= 1 ether - spent;
            vm.prank(address(fwd));
            try quota.consume(appId, us[who], g, c) {
                assertTrue(should, "consume succeeded beyond quota");
                ++appTx;
                ++userTx[who];
                gasUsed += g;
                spent += c;
            } catch {
                assertFalse(should, "consume rejected within quota");
            }
        }
        for (uint256 j; j < 3; ++j) {
            (uint256 a, uint256 u, uint256 g, uint256 s) = quota.usage(appId, us[j], day);
            assertEq(a, appTx);
            assertEq(u, userTx[j]);
            assertEq(g, gasUsed);
            assertEq(s, spent);
        }
    }

    function testFuzz_RemainingPlusUsageEqualsLimit(uint32 g1, uint32 g2) public {
        uint256 a = bound(g1, 0, 1_000_000);
        uint256 b = bound(g2, 0, 1_000_000);
        _consume(user, a, 0);
        _consume(user2, b, 0);
        (,, uint256 gLeft,) = quota.remaining(appId, user);
        assertEq(gLeft + a + b, 2_000_000);
    }
}
