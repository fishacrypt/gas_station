// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test, Vm} from "forge-std/Test.sol";
import {SponsorRegistry} from "../SponsorRegistry.sol";
import {SponsorVault} from "../SponsorVault.sol";
import {QuotaGuard} from "../QuotaGuard.sol";
import {SessionManager} from "../SessionManager.sol";
import {QMSForwarder} from "../QMSForwarder.sol";
import {GaslessCounter} from "../examples/GaslessCounter.sol";
import {ISponsorRegistry} from "../interfaces/ISponsorRegistry.sol";
import {ISessionManager} from "../interfaces/ISessionManager.sol";

/// @dev Shared deploy/wire/sign helpers for the QMS Gas Station test suites.
abstract contract QMSBase is Test {
    uint256 internal constant DAY0 = 20_000 days; // fixed UTC day start
    uint256 internal constant FUND = 100 ether;
    uint64 internal constant GAS = 100_000;
    uint128 internal constant MAX_FEE = 50 gwei;
    uint256 internal constant TX_PRICE = 10 gwei;

    SponsorRegistry internal registry;
    SponsorVault internal vault;
    QuotaGuard internal quota;
    SessionManager internal sessions;
    QMSForwarder internal fwd;
    GaslessCounter internal counter;
    GaslessCounter internal counter2;

    address internal owner = makeAddr("owner");
    address internal sponsor = makeAddr("sponsor");
    address internal sponsor2 = makeAddr("sponsor2");
    address internal relayer = makeAddr("relayer");
    address internal relayer2 = makeAddr("relayer2");
    address internal stranger = makeAddr("stranger");
    address internal payout = makeAddr("payout");

    address internal user;
    uint256 internal userPk;
    address internal user2;
    uint256 internal user2Pk;
    address internal user3;
    uint256 internal user3Pk;
    address internal sessionKey;
    uint256 internal sessionPk;
    address internal sessionKey2;
    uint256 internal sessionPk2;

    uint256 internal appId;
    uint256 internal appId2;

    function setUp() public virtual {
        vm.warp(DAY0);
        vm.roll(1000);
        vm.txGasPrice(TX_PRICE);
        (user, userPk) = makeAddrAndKey("user");
        (user2, user2Pk) = makeAddrAndKey("user2");
        (user3, user3Pk) = makeAddrAndKey("user3");
        (sessionKey, sessionPk) = makeAddrAndKey("sessionKey");
        (sessionKey2, sessionPk2) = makeAddrAndKey("sessionKey2");

        registry = new SponsorRegistry(owner);
        vault = new SponsorVault(registry, owner);
        quota = new QuotaGuard(registry, owner);
        sessions = new SessionManager(registry, owner);
        fwd = new QMSForwarder(registry, vault, quota, sessions, owner);
        counter = new GaslessCounter(address(fwd));
        counter2 = new GaslessCounter(address(fwd));

        vm.startPrank(owner);
        vault.setForwarder(address(fwd));
        quota.setConsumer(address(fwd));
        sessions.setForwarder(address(fwd));
        address[] memory pc = new address[](3);
        pc[0] = address(registry);
        pc[1] = address(vault);
        pc[2] = address(quota);
        sessions.setProtocolContracts(pc);
        vm.stopPrank();

        appId = _setupApp(sponsor, relayer, FUND);
    }

    // ---------------------------------------------------------------- setup helpers

    function _policy() internal pure returns (ISponsorRegistry.Policy memory) {
        return ISponsorRegistry.Policy({
            dailyTxQuota: 10,
            perUserDailyTxQuota: 5,
            dailyGasQuota: 2_000_000,
            dailyReimbursementCap: 10 ether,
            maxGasPerTx: 300_000,
            maxFeePerGas: 100 gwei,
            expiry: 0
        });
    }

    /// @dev Registers + activates an app, allowlists counter.increment/setValue, adds a relayer, funds it.
    function _setupApp(address s, address r, uint256 fund) internal returns (uint256 id) {
        vm.deal(s, s.balance + fund);
        vm.startPrank(s);
        id = registry.registerApp("app", s, _policy());
        registry.setActive(id, true);
        registry.setTarget(id, address(counter), true);
        bytes4[] memory sels = new bytes4[](2);
        sels[0] = GaslessCounter.increment.selector;
        sels[1] = GaslessCounter.setValue.selector;
        registry.setSelectors(id, address(counter), sels, true);
        registry.setRelayer(id, r, true);
        if (fund != 0) vault.depositFor{value: fund}(id);
        vm.stopPrank();
    }

    function _setupApp2() internal {
        appId2 = _setupApp(sponsor2, relayer2, FUND);
    }

    function _setPolicy(ISponsorRegistry.Policy memory p) internal {
        vm.prank(sponsor);
        registry.setPolicy(appId, p);
    }

    // ---------------------------------------------------------------- ForwardRequest helpers

    function _inc() internal pure returns (bytes memory) {
        return abi.encodeCall(GaslessCounter.increment, ());
    }

    function _req(address from_, bytes memory data) internal view returns (QMSForwarder.ForwardRequest memory) {
        return QMSForwarder.ForwardRequest({
            appId: appId,
            from: from_,
            to: address(counter),
            value: 0,
            gas: GAS,
            maxFeePerGas: MAX_FEE,
            nonce: fwd.nonces(from_),
            deadline: uint48(block.timestamp + 1 hours),
            data: data
        });
    }

    function _digest(QMSForwarder.ForwardRequest memory q) internal view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                fwd.FORWARD_REQUEST_TYPEHASH(), q.appId, q.from, q.to, q.value, q.gas, q.maxFeePerGas, q.nonce,
                q.deadline, keccak256(q.data)
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", fwd.DOMAIN_SEPARATOR(), structHash));
    }

    function _sign(uint256 pk, QMSForwarder.ForwardRequest memory q) internal view returns (bytes memory) {
        (uint8 v, bytes32 rr, bytes32 ss) = vm.sign(pk, _digest(q));
        return abi.encodePacked(rr, ss, v);
    }

    /// @dev Submit as `by`. Does not touch any external contract before the execute call.
    function _exec(address by, QMSForwarder.ForwardRequest memory q, bytes memory sig)
        internal
        returns (bool ok, bytes memory ret)
    {
        vm.prank(by);
        (ok, ret) = fwd.execute(q, sig);
    }

    /// @dev Default increment request signed by `pk` for `from_`, submitted by `by`.
    function _relayInc(address by, address from_, uint256 pk) internal returns (bool ok) {
        QMSForwarder.ForwardRequest memory q = _req(from_, _inc());
        bytes memory sig = _sign(pk, q);
        (ok,) = _exec(by, q, sig);
    }

    function _relayInc() internal returns (bool) {
        return _relayInc(relayer, user, userPk);
    }

    /// @dev Returns the decoded last ExecutedRequest event from recorded logs.
    function _lastExecuted(Vm.Log[] memory logs)
        internal
        pure
        returns (bool found, bool success, uint256 gasUsed, uint256 actualCost)
    {
        bytes32 sig0 = keccak256("ExecutedRequest(uint256,address,address,uint256,bool,uint256,uint256,address)");
        for (uint256 i = logs.length; i > 0; --i) {
            if (logs[i - 1].topics[0] == sig0) {
                (, success, gasUsed, actualCost,) =
                    abi.decode(logs[i - 1].data, (uint256, bool, uint256, uint256, address));
                return (true, success, gasUsed, actualCost);
            }
        }
    }

    // ---------------------------------------------------------------- Session helpers

    function _perms(address t, bytes4 s) internal pure returns (address[] memory ts, bytes4[] memory ss) {
        ts = new address[](1);
        ss = new bytes4[](1);
        ts[0] = t;
        ss[0] = s;
    }

    function _auth(
        address user_, address key, uint256 app, address[] memory ts, bytes4[] memory ss,
        uint64 expiry, uint32 maxCalls, uint256 salt
    ) internal pure returns (ISessionManager.SessionAuthorization memory) {
        return ISessionManager.SessionAuthorization({
            user: user_, sessionKey: key, appId: app, permissionsHash: keccak256(abi.encode(ts, ss)),
            expiry: expiry, maxCalls: maxCalls, salt: salt
        });
    }

    function _signAuth(uint256 pk, ISessionManager.SessionAuthorization memory a) internal view returns (bytes memory) {
        bytes32 structHash = keccak256(
            abi.encode(
                sessions.SESSION_AUTHORIZATION_TYPEHASH(), a.user, a.sessionKey, a.appId, a.permissionsHash,
                a.expiry, a.maxCalls, a.salt
            )
        );
        bytes32 d = keccak256(abi.encodePacked("\x19\x01", sessions.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 rr, bytes32 ss) = vm.sign(pk, d);
        return abi.encodePacked(rr, ss, v);
    }

    function _signRevoke(uint256 pk, address user_, address key, uint256 nonce_, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        bytes32 structHash =
            keccak256(abi.encode(sessions.REVOKE_SESSION_TYPEHASH(), user_, key, nonce_, deadline));
        bytes32 d = keccak256(abi.encodePacked("\x19\x01", sessions.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 rr, bytes32 ss) = vm.sign(pk, d);
        return abi.encodePacked(rr, ss, v);
    }

    /// @dev Registers a session (counter.increment, app `appId`, expires in 1 day) for `user_` -> `key`.
    function _registerSession(address user_, uint256 pk, address key, uint32 maxCalls, uint256 salt) internal {
        (address[] memory ts, bytes4[] memory ss) = _perms(address(counter), GaslessCounter.increment.selector);
        ISessionManager.SessionAuthorization memory a =
            _auth(user_, key, appId, ts, ss, uint64(block.timestamp + 1 days), maxCalls, salt);
        bytes memory sig = _signAuth(pk, a);
        vm.prank(stranger);
        sessions.registerSession(a, ts, ss, sig);
    }

    // ---------------------------------------------------------------- accounting helper

    /// @dev Sum of all app balances plus credits of the given relayers.
    function _liabilities(address[] memory rels) internal view returns (uint256 total) {
        uint256 n = registry.appCount();
        for (uint256 i = 1; i <= n; ++i) total += vault.balanceOf(i);
        for (uint256 j; j < rels.length; ++j) total += vault.creditsOf(rels[j]);
    }

    function _rels() internal view returns (address[] memory rels) {
        rels = new address[](2);
        rels[0] = relayer;
        rels[1] = relayer2;
    }
}
