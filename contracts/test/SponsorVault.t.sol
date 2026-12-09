// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {QMSBase} from "./Base.t.sol";
import {SponsorVault} from "../SponsorVault.sol";
import {SponsorRegistry} from "../SponsorRegistry.sol";
import {QMSForwarder} from "../QMSForwarder.sol";
import {ISponsorRegistry} from "../interfaces/ISponsorRegistry.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @dev Contract relayer that re-enters claimCredits from its receive hook.
contract ReentrantRelayer {
    SponsorVault public vault;
    bool public reentered;
    bool public reentrySucceeded;
    uint256 public received;

    constructor(SponsorVault v) {
        vault = v;
    }

    function submit(QMSForwarder f, QMSForwarder.ForwardRequest calldata q, bytes calldata sig) external {
        f.execute(q, sig);
    }

    function claim() external {
        vault.claimCredits(payable(address(this)));
    }

    receive() external payable {
        received += msg.value;
        if (!reentered) {
            reentered = true;
            try vault.claimCredits(payable(address(this))) {
                reentrySucceeded = true;
            } catch {}
        }
    }
}

/// @dev Contract sponsor whose withdraw receiver re-enters withdraw.
contract ReentrantSponsor {
    SponsorRegistry public registry;
    SponsorVault public vault;
    uint256 public appId;
    bool public reentered;
    bool public reentrySucceeded;
    uint256 public received;
    uint256 public reenterAmount;

    constructor(SponsorRegistry r, SponsorVault v, ISponsorRegistry.Policy memory p) {
        registry = r;
        vault = v;
        appId = r.registerApp("evil", address(this), p);
    }

    function fund() external payable {
        vault.depositFor{value: msg.value}(appId);
    }

    function attack(uint256 amount, uint256 again) external {
        reenterAmount = again;
        vault.withdraw(appId, amount, payable(address(this)));
    }

    receive() external payable {
        received += msg.value;
        if (!reentered) {
            reentered = true;
            try vault.withdraw(appId, reenterAmount, payable(address(this))) {
                reentrySucceeded = true;
            } catch {}
        }
    }
}

contract RejectingReceiver {
    function claim(SponsorVault v, address payable to) external {
        v.claimCredits(to);
    }
}

contract SponsorVaultTest is QMSBase {
    function _fwd() internal view returns (address) {
        return address(fwd);
    }

    // ------------------------------------------------------------ wiring

    function test_Wiring_ForwarderSetOnce() public {
        assertEq(vault.forwarder(), address(fwd));
        assertEq(address(vault.registry()), address(registry));
        vm.prank(owner);
        vm.expectRevert(SponsorVault.AlreadyWired.selector);
        vault.setForwarder(address(counter));
    }

    function test_Wiring_Validation() public {
        SponsorVault v = new SponsorVault(registry, owner);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        v.setForwarder(address(fwd));
        vm.startPrank(owner);
        vm.expectRevert(SponsorVault.InvalidAddress.selector);
        v.setForwarder(address(0));
        vm.expectRevert(SponsorVault.InvalidAddress.selector);
        v.setForwarder(makeAddr("eoa"));
        vm.stopPrank();
        vm.expectRevert(SponsorVault.InvalidAddress.selector);
        new SponsorVault(ISponsorRegistry(address(0)), owner);
    }

    function test_OnlyForwarderGuards() public {
        vm.startPrank(stranger);
        vm.expectRevert(SponsorVault.OnlyForwarder.selector);
        vault.reserve(appId, 1);
        vm.expectRevert(SponsorVault.OnlyForwarder.selector);
        vault.release(appId, 1);
        vm.expectRevert(SponsorVault.OnlyForwarder.selector);
        vault.settle(appId, relayer, 1, 1);
        vm.stopPrank();
    }

    // ------------------------------------------------------------ deposits

    function test_DepositFor_CreditsAppAndEmits() public {
        uint256 before = vault.balanceOf(appId);
        vm.deal(stranger, 3 ether);
        vm.expectEmit(true, true, false, true, address(vault));
        emit SponsorVault.Deposited(appId, stranger, 3 ether);
        vm.prank(stranger); // anyone may top up an app
        vault.depositFor{value: 3 ether}(appId);
        assertEq(vault.balanceOf(appId), before + 3 ether);
        assertEq(vault.availableOf(appId), before + 3 ether);
        assertEq(vault.availableBalance(appId), before + 3 ether);
        assertEq(address(vault).balance, before + 3 ether);
    }

    function test_RevertDepositFor_UnknownApp() public {
        vm.expectRevert(abi.encodeWithSelector(SponsorRegistry.UnknownApp.selector, 42));
        vault.depositFor{value: 0}(42);
    }

    function test_RevertDirectNativeTransfer() public {
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        (bool ok, bytes memory ret) = address(vault).call{value: 1 ether}("");
        assertFalse(ok);
        assertEq(bytes4(ret), SponsorVault.DirectDepositDisabled.selector);
        assertEq(address(vault).balance, FUND);
    }

    // ------------------------------------------------------------ reserve / release / settle

    function test_ReserveRelease_Accounting() public {
        vm.startPrank(_fwd());
        vm.expectEmit(true, false, false, true, address(vault));
        emit SponsorVault.Reserved(appId, 10 ether);
        vault.reserve(appId, 10 ether);
        assertEq(vault.reservedOf(appId), 10 ether);
        assertEq(vault.availableOf(appId), FUND - 10 ether);
        assertEq(vault.balanceOf(appId), FUND);
        vault.release(appId, 4 ether);
        assertEq(vault.reservedOf(appId), 6 ether);
        vm.stopPrank();
    }

    function test_RevertReserve_Insufficient() public {
        vm.prank(_fwd());
        vm.expectRevert(SponsorVault.InsufficientFunds.selector);
        vault.reserve(appId, FUND + 1);
        vm.prank(_fwd());
        vault.reserve(appId, FUND);
        vm.prank(_fwd());
        vm.expectRevert(SponsorVault.InsufficientFunds.selector);
        vault.reserve(appId, 1);
    }

    function test_RevertRelease_MoreThanReserved() public {
        vm.startPrank(_fwd());
        vault.reserve(appId, 5);
        vm.expectRevert(SponsorVault.InvalidReservation.selector);
        vault.release(appId, 6);
        vm.stopPrank();
    }

    function test_Settle_MovesActualCostToRelayerCredits() public {
        vm.startPrank(_fwd());
        vault.reserve(appId, 10 ether);
        vm.expectEmit(true, true, false, true, address(vault));
        emit SponsorVault.Settled(appId, relayer, 10 ether, 3 ether);
        vault.settle(appId, relayer, 10 ether, 3 ether);
        vm.stopPrank();
        assertEq(vault.balanceOf(appId), FUND - 3 ether);
        assertEq(vault.reservedOf(appId), 0, "whole reservation released");
        assertEq(vault.creditsOf(relayer), 3 ether);
        assertEq(address(vault).balance, FUND, "native balance unchanged until claimed");
    }

    function test_RevertSettle_Invalid() public {
        vm.startPrank(_fwd());
        vault.reserve(appId, 10);
        vm.expectRevert(SponsorVault.InvalidReservation.selector);
        vault.settle(appId, relayer, 10, 11); // actual > reserved
        vm.expectRevert(SponsorVault.InvalidReservation.selector);
        vault.settle(appId, relayer, 11, 5); // reserved > outstanding reservation
        vm.expectRevert(SponsorVault.InvalidAddress.selector);
        vault.settle(appId, address(0), 10, 5);
        vm.stopPrank();
    }

    // ------------------------------------------------------------ withdraw

    function test_Withdraw_HappyPathAndEmit() public {
        vm.expectEmit(true, true, true, true, address(vault));
        emit SponsorVault.Withdrawn(appId, sponsor, payout, 30 ether);
        vm.prank(sponsor);
        vault.withdraw(appId, 30 ether, payable(payout));
        assertEq(payout.balance, 30 ether);
        assertEq(vault.balanceOf(appId), FUND - 30 ether);
    }

    function test_RevertWithdraw_Auth_Zero_Overdraw() public {
        vm.prank(stranger);
        vm.expectRevert(SponsorVault.NotSponsor.selector);
        vault.withdraw(appId, 1, payable(stranger));
        vm.prank(sponsor);
        vm.expectRevert(SponsorVault.InvalidAddress.selector);
        vault.withdraw(appId, 1, payable(address(0)));
        vm.prank(sponsor);
        vm.expectRevert(SponsorVault.InsufficientFunds.selector);
        vault.withdraw(appId, FUND + 1, payable(sponsor));
    }

    function test_Withdraw_CannotTouchReservedFunds() public {
        vm.prank(_fwd());
        vault.reserve(appId, 40 ether);
        vm.prank(sponsor);
        vm.expectRevert(SponsorVault.InsufficientFunds.selector);
        vault.withdraw(appId, 60 ether + 1, payable(payout));
        vm.prank(sponsor);
        vault.withdraw(appId, 60 ether, payable(payout));
        assertEq(vault.availableOf(appId), 0);
        assertEq(vault.balanceOf(appId), 40 ether, "reserved funds stay escrowed");
        vm.prank(sponsor);
        vm.expectRevert(SponsorVault.InsufficientFunds.selector);
        vault.withdraw(appId, 1, payable(payout));
        // releasing frees them
        vm.prank(_fwd());
        vault.release(appId, 40 ether);
        vm.prank(sponsor);
        vault.withdraw(appId, 40 ether, payable(payout));
        assertEq(payout.balance, FUND);
        assertEq(address(vault).balance, 0);
    }

    function test_DoubleWithdraw_Fails() public {
        vm.prank(sponsor);
        vault.withdraw(appId, FUND, payable(payout));
        vm.prank(sponsor);
        vm.expectRevert(SponsorVault.InsufficientFunds.selector);
        vault.withdraw(appId, 1, payable(payout));
        assertEq(payout.balance, FUND);
    }

    function test_RevertWithdraw_ReceiverRejects() public {
        RejectingReceiver rr = new RejectingReceiver();
        vm.prank(sponsor);
        vm.expectRevert(SponsorVault.NativeTransferFailed.selector);
        vault.withdraw(appId, 1 ether, payable(address(rr)));
        assertEq(vault.balanceOf(appId), FUND, "state rolled back");
    }

    function test_Withdraw_IsolatedBetweenApps() public {
        _setupApp2();
        vm.prank(sponsor2);
        vm.expectRevert(SponsorVault.NotSponsor.selector);
        vault.withdraw(appId, 1 ether, payable(sponsor2));
        vm.prank(sponsor2);
        vault.withdraw(appId2, FUND, payable(sponsor2));
        assertEq(vault.balanceOf(appId), FUND, "app1 funds untouched");
        assertEq(address(vault).balance, FUND);
    }

    // ------------------------------------------------------------ credits

    function _giveCredits(uint256 amount) internal {
        vm.startPrank(_fwd());
        vault.reserve(appId, amount);
        vault.settle(appId, relayer, amount, amount);
        vm.stopPrank();
    }

    function test_ClaimCredits_PaysOnceAndDoubleClaimPaysNothing() public {
        _giveCredits(2 ether);
        vm.expectEmit(true, true, false, true, address(vault));
        emit SponsorVault.CreditsClaimed(relayer, payout, 2 ether);
        vm.prank(relayer);
        vault.claimCredits(payable(payout));
        assertEq(payout.balance, 2 ether);
        assertEq(vault.creditsOf(relayer), 0);
        vm.prank(relayer);
        vault.claimCredits(payable(payout)); // second claim: zero
        assertEq(payout.balance, 2 ether, "double claim pays nothing");
        assertEq(address(vault).balance, FUND - 2 ether);
    }

    function test_RevertClaim_ZeroAddressAndRejectingReceiver() public {
        _giveCredits(1 ether);
        vm.prank(relayer);
        vm.expectRevert(SponsorVault.InvalidAddress.selector);
        vault.claimCredits(payable(address(0)));
        RejectingReceiver rr = new RejectingReceiver();
        vm.prank(relayer);
        vm.expectRevert(SponsorVault.NativeTransferFailed.selector);
        vault.claimCredits(payable(address(rr)));
        assertEq(vault.creditsOf(relayer), 1 ether, "credits intact after failed payout");
    }

    function test_Claim_OtherRelayerCannotTakeCredits() public {
        _giveCredits(1 ether);
        vm.prank(relayer2);
        vault.claimCredits(payable(relayer2));
        assertEq(relayer2.balance, 0);
        assertEq(vault.creditsOf(relayer), 1 ether);
    }

    // ------------------------------------------------------------ reentrancy

    function test_Reentrancy_MaliciousRelayerClaim() public {
        ReentrantRelayer att = new ReentrantRelayer(vault);
        vm.prank(sponsor);
        registry.setRelayer(appId, address(att), true);
        QMSForwarder.ForwardRequest memory q = _req(user, _inc());
        bytes memory sig = _sign(userPk, q);
        att.submit(fwd, q, sig);
        uint256 credits = vault.creditsOf(address(att));
        assertGt(credits, 0);
        uint256 vaultBefore = address(vault).balance;
        att.claim();
        assertTrue(att.reentered(), "attacker did attempt re-entry");
        assertFalse(att.reentrySucceeded(), "re-entry must fail");
        assertEq(att.received(), credits, "paid exactly once");
        assertEq(address(vault).balance, vaultBefore - credits);
        assertEq(vault.creditsOf(address(att)), 0);
    }

    function test_Reentrancy_MaliciousSponsorWithdrawReceiver() public {
        ReentrantSponsor s = new ReentrantSponsor(registry, vault, _policy());
        s.fund{value: 0}(); // no-op deposit still valid
        vm.deal(address(this), 10 ether);
        s.fund{value: 5 ether}();
        uint256 id = s.appId();
        // another app's funds also sit in the vault and must remain untouched
        s.attack(2 ether, 3 ether);
        assertTrue(s.reentered());
        assertFalse(s.reentrySucceeded(), "nested withdraw must be rejected");
        assertEq(s.received(), 2 ether);
        assertEq(vault.balanceOf(id), 3 ether);
        assertEq(vault.balanceOf(appId), FUND, "other app untouched");
        assertEq(address(vault).balance, FUND + 3 ether);
    }

    // ------------------------------------------------------------ fuzz

    function testFuzz_DepositWithdrawConservation(uint96 dep, uint96 wd) public {
        vm.deal(stranger, dep);
        vm.prank(stranger);
        vault.depositFor{value: dep}(appId);
        uint256 avail = vault.availableOf(appId);
        assertEq(avail, uint256(FUND) + dep);
        uint256 amt = bound(wd, 0, avail);
        uint256 vaultBefore = address(vault).balance;
        vm.prank(sponsor);
        vault.withdraw(appId, amt, payable(payout));
        assertEq(payout.balance, amt);
        assertEq(vault.balanceOf(appId), avail - amt);
        assertEq(address(vault).balance, vaultBefore - amt);
        // anything above what is left must fail
        vm.prank(sponsor);
        vm.expectRevert(SponsorVault.InsufficientFunds.selector);
        vault.withdraw(appId, avail - amt + 1, payable(payout));
    }

    function testFuzz_SettleConservation(uint96 reserved, uint96 actual) public {
        reserved = uint96(bound(reserved, 0, FUND));
        actual = uint96(bound(actual, 0, reserved));
        vm.startPrank(_fwd());
        vault.reserve(appId, reserved);
        vault.settle(appId, relayer, reserved, actual);
        vm.stopPrank();
        assertEq(vault.balanceOf(appId) + vault.creditsOf(relayer), FUND);
        assertEq(vault.reservedOf(appId), 0);
        assertEq(address(vault).balance, vault.balanceOf(appId) + vault.creditsOf(relayer));
    }
}

/// @dev Stateful handler: deposits, withdrawals, sponsored executions, claims and day rollovers on two apps.
contract VaultHandler is QMSBase {
    uint256 public ghostIn;
    uint256 public ghostOut;
    uint256 public executed;

    constructor() {
        setUp();
        _setupApp2();
        ghostIn = 2 * FUND; // initial funding of both apps
        vm.deal(address(this), 0);
    }

    function _id(uint8 sel) internal view returns (uint256) {
        return sel % 2 == 0 ? appId : appId2;
    }

    function deposit(uint8 sel, uint96 amt) external {
        vm.deal(address(this), amt);
        vault.depositFor{value: amt}(_id(sel));
        ghostIn += amt;
    }

    function withdraw(uint8 sel, uint96 amt) external {
        uint256 id = _id(sel);
        uint256 a = bound(amt, 0, vault.availableOf(id));
        vm.prank(sel % 2 == 0 ? sponsor : sponsor2);
        vault.withdraw(id, a, payable(payout));
        ghostOut += a;
    }

    function execute(uint8 sel, uint8 who, uint32 gasSel) external {
        uint256 id = _id(sel);
        (address u, uint256 pk) = who % 3 == 0 ? (user, userPk) : who % 3 == 1 ? (user2, user2Pk) : (user3, user3Pk);
        QMSForwarder.ForwardRequest memory q = _req(u, _inc());
        q.appId = id;
        q.gas = uint64(bound(gasSel, 40_000, 300_000));
        bytes memory sig = _sign(pk, q);
        vm.prank(sel % 2 == 0 ? relayer : relayer2);
        try fwd.execute(q, sig) {
            ++executed;
        } catch {}
    }

    function claim(uint8 sel) external {
        address rel = sel % 2 == 0 ? relayer : relayer2;
        uint256 c = vault.creditsOf(rel);
        vm.prank(rel);
        vault.claimCredits(payable(payout));
        ghostOut += c;
    }

    function nextTime(uint32 secs) external {
        vm.warp(block.timestamp + bound(secs, 0, 2 days));
    }

    function liabilities() external view returns (uint256) {
        return _liabilities(_rels());
    }

    function reservedTotal() external view returns (uint256) {
        return vault.reservedOf(appId) + vault.reservedOf(appId2);
    }

    function vaultBalance() external view returns (uint256) {
        return address(vault).balance;
    }
}

contract SponsorVaultInvariantTest is QMSBase {
    VaultHandler internal handler;

    function setUp() public override {
        handler = new VaultHandler();
        targetContract(address(handler));
        targetSender(makeAddr("fuzzCaller")); // keep protocol contracts out of the sender pool
        bytes4[] memory sels = new bytes4[](5);
        sels[0] = VaultHandler.deposit.selector;
        sels[1] = VaultHandler.withdraw.selector;
        sels[2] = VaultHandler.execute.selector;
        sels[3] = VaultHandler.claim.selector;
        sels[4] = VaultHandler.nextTime.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: sels}));
    }

    /// native balance == sum(app balances) + sum(relayer credits)
    function invariant_VaultBalanceEqualsBalancesPlusCredits() public view {
        assertEq(handler.vaultBalance(), handler.liabilities());
    }

    /// native balance == everything ever deposited minus everything ever paid out
    function invariant_VaultBalanceMatchesGhostFlows() public view {
        assertEq(handler.vaultBalance(), handler.ghostIn() - handler.ghostOut());
    }

    /// no reservation outlives a transaction
    function invariant_NoDanglingReservations() public view {
        assertEq(handler.reservedTotal(), 0);
    }
}
