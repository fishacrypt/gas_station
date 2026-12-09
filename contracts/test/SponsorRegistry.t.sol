// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {QMSBase} from "./Base.t.sol";
import {SponsorRegistry} from "../SponsorRegistry.sol";
import {ISponsorRegistry} from "../interfaces/ISponsorRegistry.sol";
import {GaslessCounter} from "../examples/GaslessCounter.sol";

contract SponsorRegistryTest is QMSBase {
    // ------------------------------------------------------------ registration

    function test_RegisterApp_StoresAppInactiveAndEmits() public {
        ISponsorRegistry.Policy memory p = _policy();
        uint256 expectedId = registry.appCount() + 1;
        vm.expectEmit(true, true, false, true, address(registry));
        emit SponsorRegistry.AppRegistered(expectedId, sponsor2, "new", p);
        vm.prank(sponsor2);
        uint256 id = registry.registerApp("new", sponsor2, p);
        assertEq(id, expectedId);
        assertEq(registry.appCount(), expectedId);
        assertEq(registry.sponsorOf(id), sponsor2);
        ISponsorRegistry.App memory a = registry.getApp(id);
        assertEq(a.name, "new");
        assertFalse(a.active);
        assertEq(a.pendingSponsor, address(0));
        assertFalse(registry.isActive(id), "new apps start inactive");
        assertEq(registry.getPolicy(id).dailyTxQuota, p.dailyTxQuota);
    }

    function test_RegisterApp_ConsecutiveIdsIndependent() public {
        vm.prank(sponsor2);
        uint256 a = registry.registerApp("a", sponsor2, _policy());
        vm.prank(stranger);
        uint256 b = registry.registerApp("b", stranger, _policy());
        assertEq(b, a + 1);
        assertEq(registry.sponsorOf(a), sponsor2);
        assertEq(registry.sponsorOf(b), stranger);
    }

    function test_RevertRegisterApp_SponsorMustBeCaller() public {
        ISponsorRegistry.Policy memory p = _policy();
        vm.prank(stranger);
        vm.expectRevert(SponsorRegistry.NotSponsor.selector);
        registry.registerApp("x", sponsor2, p);
    }

    function test_RevertRegisterApp_InvalidPolicies() public {
        ISponsorRegistry.Policy memory p = _policy();
        p.maxGasPerTx = 0;
        _expectInvalidRegister(p);
        p = _policy();
        p.maxFeePerGas = 0;
        _expectInvalidRegister(p);
        p = _policy();
        p.dailyTxQuota = 0;
        p.perUserDailyTxQuota = 0;
        _expectInvalidRegister(p);
        p = _policy();
        p.perUserDailyTxQuota = p.dailyTxQuota + 1;
        _expectInvalidRegister(p);
        p = _policy();
        p.maxGasPerTx = uint64(p.dailyGasQuota) + 1;
        _expectInvalidRegister(p);
    }

    function _expectInvalidRegister(ISponsorRegistry.Policy memory p) internal {
        vm.prank(sponsor2);
        vm.expectRevert(SponsorRegistry.InvalidPolicy.selector);
        registry.registerApp("bad", sponsor2, p);
    }

    function test_RegisterApp_BoundaryPolicyAccepted() public {
        ISponsorRegistry.Policy memory p = _policy();
        p.perUserDailyTxQuota = p.dailyTxQuota; // equal is valid
        p.maxGasPerTx = uint64(p.dailyGasQuota); // equal is valid
        vm.prank(sponsor2);
        registry.registerApp("edge", sponsor2, p);
        p.perUserDailyTxQuota = 0; // zero per-user quota is allowed by validation
        vm.prank(sponsor2);
        registry.registerApp("edge0", sponsor2, p);
    }

    // ------------------------------------------------------------ activation

    function test_SetActive_TogglesAndEmits() public {
        vm.expectEmit(true, false, false, true, address(registry));
        emit SponsorRegistry.ActivationChanged(appId, false);
        vm.prank(sponsor);
        registry.setActive(appId, false);
        assertFalse(registry.isActive(appId));
        vm.prank(sponsor);
        registry.setActive(appId, true);
        assertTrue(registry.isActive(appId));
    }

    function test_RevertSetActive_NonSponsor() public {
        vm.prank(stranger);
        vm.expectRevert(SponsorRegistry.NotSponsor.selector);
        registry.setActive(appId, false);
    }

    function test_IsActive_FalseAfterPolicyExpiry() public {
        ISponsorRegistry.Policy memory p = _policy();
        p.expiry = uint64(block.timestamp + 1 days);
        _setPolicy(p);
        assertTrue(registry.isActive(appId));
        vm.warp(block.timestamp + 1 days - 1);
        assertTrue(registry.isActive(appId));
        vm.warp(block.timestamp + 1);
        assertFalse(registry.isActive(appId), "expired exactly at expiry");
    }

    function test_UnknownApp() public {
        assertFalse(registry.isActive(999));
        vm.expectRevert(abi.encodeWithSelector(SponsorRegistry.UnknownApp.selector, 999));
        registry.sponsorOf(999);
        vm.expectRevert(abi.encodeWithSelector(SponsorRegistry.UnknownApp.selector, 999));
        registry.getPolicy(999);
        vm.expectRevert(abi.encodeWithSelector(SponsorRegistry.UnknownApp.selector, 0));
        registry.getApp(0);
        vm.prank(sponsor);
        vm.expectRevert(abi.encodeWithSelector(SponsorRegistry.UnknownApp.selector, 999));
        registry.setActive(999, true);
    }

    // ------------------------------------------------------------ policy

    function test_SetPolicy_UpdatesAndEmits() public {
        ISponsorRegistry.Policy memory p = _policy();
        p.dailyTxQuota = 77;
        p.perUserDailyTxQuota = 7;
        p.maxFeePerGas = 3 gwei;
        vm.expectEmit(true, false, false, true, address(registry));
        emit SponsorRegistry.PolicyChanged(appId, p);
        vm.prank(sponsor);
        registry.setPolicy(appId, p);
        ISponsorRegistry.Policy memory got = registry.getPolicy(appId);
        assertEq(got.dailyTxQuota, 77);
        assertEq(got.perUserDailyTxQuota, 7);
        assertEq(got.maxFeePerGas, 3 gwei);
    }

    function test_RevertSetPolicy_InvalidAndUnauthorized() public {
        ISponsorRegistry.Policy memory p = _policy();
        p.dailyTxQuota = 0;
        p.perUserDailyTxQuota = 0;
        vm.prank(sponsor);
        vm.expectRevert(SponsorRegistry.InvalidPolicy.selector);
        registry.setPolicy(appId, p);
        p = _policy();
        p.maxFeePerGas = 0;
        vm.prank(sponsor);
        vm.expectRevert(SponsorRegistry.InvalidPolicy.selector);
        registry.setPolicy(appId, p);
        p = _policy();
        vm.prank(stranger);
        vm.expectRevert(SponsorRegistry.NotSponsor.selector);
        registry.setPolicy(appId, p);
    }

    function testFuzz_PolicyValidation(
        uint128 dTx, uint128 uTx, uint128 dGas, uint128 cap, uint64 maxGas, uint128 maxFee
    ) public {
        ISponsorRegistry.Policy memory p = ISponsorRegistry.Policy(dTx, uTx, dGas, cap, maxGas, maxFee, 0);
        bool valid = maxGas != 0 && maxFee != 0 && dTx != 0 && uTx <= dTx && maxGas <= dGas;
        vm.prank(sponsor2);
        if (!valid) vm.expectRevert(SponsorRegistry.InvalidPolicy.selector);
        registry.registerApp("f", sponsor2, p);
    }

    // ------------------------------------------------------------ two-step sponsor transfer

    function test_SponsorTransfer_TwoStep() public {
        address newS = makeAddr("newSponsor");
        vm.expectEmit(true, true, true, true, address(registry));
        emit SponsorRegistry.SponsorProposed(appId, sponsor, newS);
        vm.prank(sponsor);
        registry.proposeSponsor(appId, newS);
        assertEq(registry.sponsorOf(appId), sponsor, "sponsor unchanged until accepted");
        assertEq(registry.getApp(appId).pendingSponsor, newS);

        vm.expectEmit(true, true, true, true, address(registry));
        emit SponsorRegistry.SponsorTransferred(appId, sponsor, newS);
        vm.prank(newS);
        registry.acceptSponsor(appId);
        assertEq(registry.sponsorOf(appId), newS);
        assertEq(registry.getApp(appId).pendingSponsor, address(0));

        // old sponsor loses control, new sponsor gains it
        vm.prank(sponsor);
        vm.expectRevert(SponsorRegistry.NotSponsor.selector);
        registry.setActive(appId, false);
        vm.prank(newS);
        registry.setActive(appId, false);
        assertFalse(registry.isActive(appId));
    }

    function test_SponsorTransfer_NewSponsorControlsFunds() public {
        address newS = makeAddr("newSponsor");
        vm.prank(sponsor);
        registry.proposeSponsor(appId, newS);
        vm.prank(newS);
        registry.acceptSponsor(appId);
        vm.prank(sponsor);
        vm.expectRevert();
        vault.withdraw(appId, 1 ether, payable(sponsor));
        vm.prank(newS);
        vault.withdraw(appId, 1 ether, payable(newS));
        assertEq(newS.balance, 1 ether);
    }

    function test_RevertSponsorTransfer_Invalid() public {
        vm.prank(sponsor);
        vm.expectRevert(SponsorRegistry.InvalidAddress.selector);
        registry.proposeSponsor(appId, address(0));
        vm.prank(stranger);
        vm.expectRevert(SponsorRegistry.NotSponsor.selector);
        registry.proposeSponsor(appId, stranger);
        // accept without being proposed
        vm.prank(stranger);
        vm.expectRevert(SponsorRegistry.NotPendingSponsor.selector);
        registry.acceptSponsor(appId);
        // the current sponsor cannot self-accept when someone else is pending
        vm.prank(sponsor);
        registry.proposeSponsor(appId, stranger);
        vm.prank(sponsor);
        vm.expectRevert(SponsorRegistry.NotPendingSponsor.selector);
        registry.acceptSponsor(appId);
    }

    function test_SponsorTransfer_ReproposeOverridesPending() public {
        address a = makeAddr("a");
        address b = makeAddr("b");
        vm.startPrank(sponsor);
        registry.proposeSponsor(appId, a);
        registry.proposeSponsor(appId, b);
        vm.stopPrank();
        vm.prank(a);
        vm.expectRevert(SponsorRegistry.NotPendingSponsor.selector);
        registry.acceptSponsor(appId);
        vm.prank(b);
        registry.acceptSponsor(appId);
        assertEq(registry.sponsorOf(appId), b);
        // acceptance cannot be replayed
        vm.prank(b);
        vm.expectRevert(SponsorRegistry.NotPendingSponsor.selector);
        registry.acceptSponsor(appId);
    }

    // ------------------------------------------------------------ targets / selectors / relayers

    function test_SetTarget_AndSelector() public {
        address t = address(counter2);
        assertFalse(registry.isTargetAllowed(appId, t));
        vm.expectEmit(true, true, false, true, address(registry));
        emit SponsorRegistry.TargetChanged(appId, t, true);
        vm.prank(sponsor);
        registry.setTarget(appId, t, true);
        assertTrue(registry.isTargetAllowed(appId, t));
        assertFalse(registry.isCallAllowed(appId, t, GaslessCounter.increment.selector), "target alone insufficient");

        vm.expectEmit(true, true, true, true, address(registry));
        emit SponsorRegistry.SelectorChanged(appId, t, GaslessCounter.increment.selector, true);
        vm.prank(sponsor);
        registry.setSelector(appId, t, GaslessCounter.increment.selector, true);
        assertTrue(registry.isCallAllowed(appId, t, GaslessCounter.increment.selector));
        assertFalse(registry.isCallAllowed(appId, t, GaslessCounter.setValue.selector));

        // disabling the target disables every selector
        vm.prank(sponsor);
        registry.setTarget(appId, t, false);
        assertFalse(registry.isCallAllowed(appId, t, GaslessCounter.increment.selector));
    }

    function test_SetTargetsAndSelectors_Batches() public {
        address[] memory ts = new address[](2);
        ts[0] = address(counter2);
        ts[1] = makeAddr("other");
        vm.prank(sponsor);
        registry.setTargets(appId, ts, true);
        assertTrue(registry.isTargetAllowed(appId, ts[0]));
        assertTrue(registry.isTargetAllowed(appId, ts[1]));

        bytes4[] memory ss = new bytes4[](2);
        ss[0] = 0x11111111;
        ss[1] = 0x22222222;
        vm.prank(sponsor);
        registry.setSelectors(appId, ts[0], ss, true);
        assertTrue(registry.isCallAllowed(appId, ts[0], 0x11111111));
        assertTrue(registry.isCallAllowed(appId, ts[0], 0x22222222));
        assertFalse(registry.isCallAllowed(appId, ts[1], 0x11111111), "selectors are per target");
    }

    function test_RevertBatches_EmptyOrTooLarge() public {
        address[] memory empty = new address[](0);
        vm.prank(sponsor);
        vm.expectRevert(SponsorRegistry.InvalidBatch.selector);
        registry.setTargets(appId, empty, true);
        address[] memory big = new address[](257);
        for (uint256 i; i < big.length; ++i) big[i] = address(uint160(0x1000 + i));
        vm.prank(sponsor);
        vm.expectRevert(SponsorRegistry.InvalidBatch.selector);
        registry.setTargets(appId, big, true);
        bytes4[] memory noSel = new bytes4[](0);
        vm.prank(sponsor);
        vm.expectRevert(SponsorRegistry.InvalidBatch.selector);
        registry.setSelectors(appId, address(counter), noSel, true);
        bytes4[] memory bigSel = new bytes4[](257);
        vm.prank(sponsor);
        vm.expectRevert(SponsorRegistry.InvalidBatch.selector);
        registry.setSelectors(appId, address(counter), bigSel, true);
    }

    function test_RevertTargets_InvalidAddressesAndAuth() public {
        vm.startPrank(sponsor);
        vm.expectRevert(SponsorRegistry.InvalidAddress.selector);
        registry.setTarget(appId, address(0), true);
        vm.expectRevert(SponsorRegistry.InvalidAddress.selector);
        registry.setTarget(appId, address(registry), true);
        vm.expectRevert(SponsorRegistry.InvalidAddress.selector);
        registry.setSelector(appId, address(0), 0x12345678, true);
        vm.stopPrank();
        vm.startPrank(stranger);
        vm.expectRevert(SponsorRegistry.NotSponsor.selector);
        registry.setTarget(appId, address(counter2), true);
        vm.expectRevert(SponsorRegistry.NotSponsor.selector);
        registry.setSelector(appId, address(counter), 0x12345678, true);
        vm.expectRevert(SponsorRegistry.NotSponsor.selector);
        registry.setRelayer(appId, stranger, true);
        vm.stopPrank();
    }

    function test_SetRelayer_AddRemoveAndEmit() public {
        assertTrue(registry.isRelayer(appId, relayer));
        assertFalse(registry.isRelayer(appId, relayer2));
        vm.expectEmit(true, true, false, true, address(registry));
        emit SponsorRegistry.RelayerChanged(appId, relayer2, true);
        vm.prank(sponsor);
        registry.setRelayer(appId, relayer2, true);
        assertTrue(registry.isRelayer(appId, relayer2));
        vm.prank(sponsor);
        registry.setRelayer(appId, relayer2, false);
        assertFalse(registry.isRelayer(appId, relayer2));
        vm.prank(sponsor);
        vm.expectRevert(SponsorRegistry.InvalidAddress.selector);
        registry.setRelayer(appId, address(0), true);
    }

    function test_AllowlistsAreIsolatedPerApp() public {
        _setupApp2();
        assertTrue(registry.isCallAllowed(appId2, address(counter), GaslessCounter.increment.selector));
        vm.prank(sponsor);
        registry.setTarget(appId, address(counter), false);
        assertFalse(registry.isCallAllowed(appId, address(counter), GaslessCounter.increment.selector));
        assertTrue(registry.isCallAllowed(appId2, address(counter), GaslessCounter.increment.selector));
        assertFalse(registry.isRelayer(appId2, relayer), "relayer of app1 is not relayer of app2");
        assertFalse(registry.isRelayer(appId, relayer2));
    }
}
