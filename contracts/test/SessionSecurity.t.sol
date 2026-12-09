// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {QMSBase} from "./Base.t.sol";
import {QMSForwarder} from "../QMSForwarder.sol";
import {QuotaGuard} from "../QuotaGuard.sol";
import {SessionManager} from "../SessionManager.sol";
import {SponsorRegistry} from "../SponsorRegistry.sol";
import {GaslessCounter} from "../examples/GaslessCounter.sol";
import {ISessionManager} from "../interfaces/ISessionManager.sol";
import {ISponsorRegistry} from "../interfaces/ISponsorRegistry.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

contract SessionSecurityTest is QMSBase {
    bytes4 internal constant INC = GaslessCounter.increment.selector;
    bytes4 internal constant SET = GaslessCounter.setValue.selector;

    function _expiry() internal view returns (uint64) {
        return uint64(block.timestamp + 1 days);
    }

    function _sessReq(address from_, bytes memory data) internal view returns (QMSForwarder.ForwardRequest memory) {
        return _req(from_, data);
    }

    /// @dev Submit a request signed by `spk` (a session key) and assert the revert selector.
    function _sessFail(bytes4 sel, uint256 spk, QMSForwarder.ForwardRequest memory q) internal {
        bytes memory sig = _sign(spk, q);
        vm.expectRevert(sel);
        _exec(relayer, q, sig);
    }

    function _sessInc(uint256 spk, address from_) internal returns (bool ok) {
        QMSForwarder.ForwardRequest memory q = _sessReq(from_, _inc());
        (ok,) = _exec(relayer, q, _sign(spk, q));
    }

    function _registerExpectRevert(bytes memory err, ISessionManager.SessionAuthorization memory a,
        address[] memory ts, bytes4[] memory ss, bytes memory sig) internal {
        vm.expectRevert(err);
        sessions.registerSession(a, ts, ss, sig);
    }

    // ------------------------------------------------------------ wiring

    function test_Wiring_SetOnceAndProtocolList() public {
        assertEq(sessions.forwarder(), address(fwd));
        assertTrue(sessions.protocolContractsSet());
        assertTrue(sessions.isProtocolContract(address(registry)));
        assertTrue(sessions.isProtocolContract(address(vault)));
        assertTrue(sessions.isProtocolContract(address(quota)));
        assertTrue(sessions.isProtocolContract(address(fwd)));
        assertTrue(sessions.isProtocolContract(address(sessions)));
        assertFalse(sessions.isProtocolContract(address(counter)));
        vm.startPrank(owner);
        vm.expectRevert(SessionManager.AlreadyWired.selector);
        sessions.setForwarder(address(counter));
        address[] memory pc = new address[](3);
        pc[0] = address(registry);
        pc[1] = address(vault);
        pc[2] = address(quota);
        vm.expectRevert(SessionManager.AlreadyWired.selector);
        sessions.setProtocolContracts(pc);
        vm.stopPrank();
    }

    function test_Wiring_Validation() public {
        SessionManager s = new SessionManager(registry, owner);
        (address[] memory ts, bytes4[] memory ss) = _perms(address(counter), INC);
        ISessionManager.SessionAuthorization memory a = _auth(user, sessionKey, appId, ts, ss, _expiry(), 1, 1);
        vm.expectRevert(SessionManager.NotWired.selector);
        s.registerSession(a, ts, ss, hex"00");

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        s.setForwarder(address(fwd));
        vm.startPrank(owner);
        vm.expectRevert(SessionManager.InvalidAddress.selector);
        s.setForwarder(address(0));
        vm.expectRevert(SessionManager.InvalidAddress.selector);
        s.setForwarder(makeAddr("eoa"));
        vm.expectRevert(SessionManager.InvalidAddress.selector);
        s.setForwarder(address(registry)); // protocol contract cannot double as forwarder
        s.setForwarder(address(fwd));

        address[] memory pc = new address[](2);
        vm.expectRevert(SessionManager.InvalidPermissions.selector);
        s.setProtocolContracts(pc);
        pc = new address[](3);
        pc[0] = address(vault); // first entry must be the registry
        pc[1] = address(registry);
        pc[2] = address(quota);
        vm.expectRevert(SessionManager.InvalidPermissions.selector);
        s.setProtocolContracts(pc);
        pc[0] = address(registry);
        pc[1] = makeAddr("eoa2");
        vm.expectRevert(SessionManager.InvalidAddress.selector);
        s.setProtocolContracts(pc);
        pc[1] = address(registry); // duplicate
        vm.expectRevert(SessionManager.InvalidAddress.selector);
        s.setProtocolContracts(pc);
        pc[1] = address(fwd); // forwarder is already protected
        vm.expectRevert(SessionManager.InvalidAddress.selector);
        s.setProtocolContracts(pc);
        pc[1] = address(vault);
        s.setProtocolContracts(pc);
        vm.stopPrank();
        assertTrue(s.protocolContractsSet());
        vm.expectRevert(SessionManager.InvalidAddress.selector);
        new SessionManager(ISponsorRegistry(address(0)), owner);
    }

    function test_ConsumeCall_OnlyForwarder() public {
        _registerSession(user, userPk, sessionKey, 3, 1);
        vm.prank(relayer);
        vm.expectRevert(SessionManager.OnlyForwarder.selector);
        sessions.consumeCall(user, sessionKey, appId, address(counter), INC, 0);
        vm.prank(user);
        vm.expectRevert(SessionManager.OnlyForwarder.selector);
        sessions.consumeCall(user, sessionKey, appId, address(counter), INC, 0);
        assertEq(sessions.getSession(user, sessionKey).used, 0);
    }

    // ------------------------------------------------------------ registration

    function test_Register_StoresSessionAndEmits() public {
        (address[] memory ts, bytes4[] memory ss) = _perms(address(counter), INC);
        ISessionManager.SessionAuthorization memory a = _auth(user, sessionKey, appId, ts, ss, _expiry(), 3, 42);
        bytes memory sig = _signAuth(userPk, a);
        vm.expectEmit(true, true, true, true, address(sessions));
        emit SessionManager.SessionRegistered(user, sessionKey, appId, a.permissionsHash, a.expiry, 3, 42);
        vm.prank(stranger); // anyone may submit the user's signed authorization
        sessions.registerSession(a, ts, ss, sig);
        ISessionManager.Session memory s = sessions.getSession(user, sessionKey);
        assertEq(s.appId, appId);
        assertEq(s.expiry, a.expiry);
        assertEq(s.maxCalls, 3);
        assertEq(s.used, 0);
        assertFalse(s.revoked);
        assertTrue(sessions.isSessionValid(user, sessionKey));
        assertTrue(sessions.usedSalts(user, 42));
        assertTrue(sessions.allowedCall(user, sessionKey, keccak256(abi.encode(address(counter), INC))));
        assertFalse(sessions.allowedCall(user, sessionKey, keccak256(abi.encode(address(counter), SET))));
        assertTrue(sessions.isCallAllowedForSession(user, sessionKey, appId, address(counter), INC, 0));
    }

    function test_Register_MultiplePermissionsAndPermissionEvent() public {
        address[] memory ts = new address[](2);
        bytes4[] memory ss = new bytes4[](2);
        ts[0] = address(counter);
        ss[0] = INC;
        ts[1] = address(counter);
        ss[1] = SET;
        ISessionManager.SessionAuthorization memory a = _auth(user, sessionKey, appId, ts, ss, _expiry(), 5, 1);
        vm.expectEmit(true, true, true, true, address(sessions));
        emit SessionManager.SessionPermissionGranted(user, sessionKey, address(counter), INC);
        sessions.registerSession(a, ts, ss, _signAuth(userPk, a));
        assertTrue(sessions.isCallAllowedForSession(user, sessionKey, appId, address(counter), SET, 0));
    }

    function test_Revert_Register_InvalidAuthorization() public {
        (address[] memory ts, bytes4[] memory ss) = _perms(address(counter), INC);
        bytes memory err = abi.encodeWithSelector(SessionManager.InvalidAuthorization.selector);
        ISessionManager.SessionAuthorization memory a = _auth(address(0), sessionKey, appId, ts, ss, _expiry(), 1, 1);
        _registerExpectRevert(err, a, ts, ss, hex"");
        a = _auth(user, address(0), appId, ts, ss, _expiry(), 1, 1);
        _registerExpectRevert(err, a, ts, ss, hex"");
        a = _auth(user, user, appId, ts, ss, _expiry(), 1, 1); // key == user
        _registerExpectRevert(err, a, ts, ss, hex"");
        a = _auth(user, sessionKey, appId, ts, ss, uint64(block.timestamp), 1, 1); // expiry == now
        _registerExpectRevert(err, a, ts, ss, hex"");
        a = _auth(user, sessionKey, appId, ts, ss, _expiry(), 0, 1); // zero calls
        _registerExpectRevert(err, a, ts, ss, hex"");
    }

    function test_Revert_Register_InvalidPermissions() public {
        bytes memory err = abi.encodeWithSelector(SessionManager.InvalidPermissions.selector);
        (address[] memory ts, bytes4[] memory ss) = _perms(address(counter), INC);
        ISessionManager.SessionAuthorization memory a = _auth(user, sessionKey, appId, ts, ss, _expiry(), 1, 1);
        // hash does not match supplied arrays
        (address[] memory ts2, bytes4[] memory ss2) = _perms(address(counter), SET);
        _registerExpectRevert(err, a, ts2, ss2, _signAuth(userPk, a));
        // empty
        address[] memory e = new address[](0);
        bytes4[] memory es = new bytes4[](0);
        a = _auth(user, sessionKey, appId, e, es, _expiry(), 1, 1);
        _registerExpectRevert(err, a, e, es, _signAuth(userPk, a));
        // length mismatch
        bytes4[] memory two = new bytes4[](2);
        a = _auth(user, sessionKey, appId, ts, two, _expiry(), 1, 1);
        _registerExpectRevert(err, a, ts, two, _signAuth(userPk, a));
        // more than 32 entries
        address[] memory big = new address[](33);
        bytes4[] memory bigS = new bytes4[](33);
        for (uint256 i; i < 33; ++i) big[i] = address(uint160(0x5000 + i));
        a = _auth(user, sessionKey, appId, big, bigS, _expiry(), 1, 1);
        _registerExpectRevert(err, a, big, bigS, _signAuth(userPk, a));
    }

    function test_Revert_Register_InvalidSignature() public {
        (address[] memory ts, bytes4[] memory ss) = _perms(address(counter), INC);
        ISessionManager.SessionAuthorization memory a = _auth(user, sessionKey, appId, ts, ss, _expiry(), 1, 1);
        bytes memory err = abi.encodeWithSelector(SessionManager.InvalidSignature.selector);
        _registerExpectRevert(err, a, ts, ss, _signAuth(user2Pk, a)); // somebody else signed
        bytes memory sig = _signAuth(userPk, a);
        a.maxCalls = 2; // tampered after signing
        _registerExpectRevert(err, a, ts, ss, sig);
        a.maxCalls = 1;
        a.appId = appId + 0; // sanity: untampered passes
        sessions.registerSession(a, ts, ss, sig);
        // the session key itself cannot authorize its own session for someone else
        a = _auth(user2, sessionKey2, appId, ts, ss, _expiry(), 1, 9);
        _registerExpectRevert(err, a, ts, ss, _signAuth(sessionPk2, a));
    }

    function test_Revert_Register_UnknownApp() public {
        (address[] memory ts, bytes4[] memory ss) = _perms(address(counter), INC);
        ISessionManager.SessionAuthorization memory a = _auth(user, sessionKey, 999, ts, ss, _expiry(), 1, 1);
        bytes memory sig = _signAuth(userPk, a);
        vm.expectRevert(abi.encodeWithSelector(SponsorRegistry.UnknownApp.selector, 999));
        sessions.registerSession(a, ts, ss, sig);
    }

    function test_Revert_Register_ProtocolContractTargets() public {
        address[5] memory prot = [address(registry), address(vault), address(quota), address(sessions), address(fwd)];
        for (uint256 i; i < prot.length; ++i) {
            (address[] memory ts, bytes4[] memory ss) = _perms(prot[i], bytes4(0x12345678));
            ISessionManager.SessionAuthorization memory a = _auth(user, sessionKey, appId, ts, ss, _expiry(), 1, 100 + i);
            _registerExpectRevert(
                abi.encodeWithSelector(SessionManager.ProtocolTarget.selector), a, ts, ss, _signAuth(userPk, a)
            );
        }
        // one protocol target hidden among legitimate ones still rejects the whole registration
        address[] memory ts2 = new address[](2);
        bytes4[] memory ss2 = new bytes4[](2);
        ts2[0] = address(counter);
        ss2[0] = INC;
        ts2[1] = address(vault);
        ss2[1] = SponsorVaultSel.CLAIM;
        ISessionManager.SessionAuthorization memory b = _auth(user, sessionKey, appId, ts2, ss2, _expiry(), 1, 7);
        _registerExpectRevert(
            abi.encodeWithSelector(SessionManager.ProtocolTarget.selector), b, ts2, ss2, _signAuth(userPk, b)
        );
        assertFalse(sessions.isSessionValid(user, sessionKey));
        // zero address target
        (address[] memory tz, bytes4[] memory sz) = _perms(address(0), INC);
        b = _auth(user, sessionKey, appId, tz, sz, _expiry(), 1, 8);
        _registerExpectRevert(
            abi.encodeWithSelector(SessionManager.ProtocolTarget.selector), b, tz, sz, _signAuth(userPk, b)
        );
    }

    function test_Revert_Register_SlotReuseWhileActive() public {
        _registerSession(user, userPk, sessionKey, 3, 1);
        (address[] memory ts, bytes4[] memory ss) = _perms(address(counter), INC);
        ISessionManager.SessionAuthorization memory a = _auth(user, sessionKey, appId, ts, ss, _expiry(), 9, 2);
        _registerExpectRevert(abi.encodeWithSelector(SessionManager.SlotActive.selector), a, ts, ss, _signAuth(userPk, a));
        assertEq(sessions.getSession(user, sessionKey).maxCalls, 3, "original session untouched");
    }

    function test_Revert_Register_ExhaustedSlotStillActiveUntilExpiryOrRevoke() public {
        _registerSession(user, userPk, sessionKey, 1, 1);
        assertTrue(_sessInc(sessionPk, user));
        assertFalse(sessions.isSessionValid(user, sessionKey), "exhausted");
        (address[] memory ts, bytes4[] memory ss) = _perms(address(counter), INC);
        ISessionManager.SessionAuthorization memory a = _auth(user, sessionKey, appId, ts, ss, _expiry(), 5, 2);
        bytes memory sig = _signAuth(userPk, a);
        _registerExpectRevert(abi.encodeWithSelector(SessionManager.SlotActive.selector), a, ts, ss, sig);
        vm.warp(block.timestamp + 1 days); // after expiry the slot frees up
        a = _auth(user, sessionKey, appId, ts, ss, _expiry(), 5, 2);
        sessions.registerSession(a, ts, ss, _signAuth(userPk, a));
        assertEq(sessions.getSession(user, sessionKey).used, 0, "fresh counters");
        assertTrue(sessions.isSessionValid(user, sessionKey));
    }

    function test_Revert_Register_SaltReuse() public {
        _registerSession(user, userPk, sessionKey, 1, 77);
        (address[] memory ts, bytes4[] memory ss) = _perms(address(counter), INC);
        // same salt, different key: still rejected (salts are permanent per user)
        ISessionManager.SessionAuthorization memory a = _auth(user, sessionKey2, appId, ts, ss, _expiry(), 1, 77);
        _registerExpectRevert(abi.encodeWithSelector(SessionManager.SaltUsed.selector), a, ts, ss, _signAuth(userPk, a));
        // another user may use the same salt number
        _registerSession(user2, user2Pk, sessionKey, 1, 77);
        // salt stays burned after revocation and after expiry
        vm.prank(user);
        sessions.revokeSession(sessionKey);
        a = _auth(user, sessionKey, appId, ts, ss, _expiry(), 1, 77);
        _registerExpectRevert(abi.encodeWithSelector(SessionManager.SaltUsed.selector), a, ts, ss, _signAuth(userPk, a));
    }

    function test_Register_AfterRevocation_NewSaltAllowed_OldPermissionsDoNotLeak() public {
        _registerSession(user, userPk, sessionKey, 5, 1); // permits increment
        vm.prank(user);
        sessions.revokeSession(sessionKey);
        (address[] memory ts, bytes4[] memory ss) = _perms(address(counter), SET); // new session: only setValue
        ISessionManager.SessionAuthorization memory a = _auth(user, sessionKey, appId, ts, ss, _expiry(), 5, 2);
        sessions.registerSession(a, ts, ss, _signAuth(userPk, a));
        assertTrue(sessions.isCallAllowedForSession(user, sessionKey, appId, address(counter), SET, 0));
        assertFalse(sessions.isCallAllowedForSession(user, sessionKey, appId, address(counter), INC, 0), "stale grant");
        QMSForwarder.ForwardRequest memory q = _sessReq(user, _inc());
        _sessFail(SessionManager.InvalidSession.selector, sessionPk, q);
    }

    // ------------------------------------------------------------ session execution

    function test_Session_HappyPath_RecipientSeesUserNotSessionKey() public {
        _registerSession(user, userPk, sessionKey, 3, 1);
        QMSForwarder.ForwardRequest memory q = _sessReq(user, _inc());
        bytes memory sig = _sign(sessionPk, q);
        vm.expectEmit(true, true, true, true, address(sessions)); // emitted first (during authentication)
        emit SessionManager.SessionCallConsumed(user, sessionKey, appId, 1);
        vm.expectEmit(true, false, false, true, address(counter));
        emit GaslessCounter.ValueChanged(user, 0, 1);
        (bool ok,) = _exec(relayer, q, sig);
        assertTrue(ok);
        assertEq(counter.value(), 1);
        assertEq(sessions.getSession(user, sessionKey).used, 1);
        assertEq(fwd.nonces(user), 1, "session shares the user's nonce");
        assertEq(fwd.nonces(sessionKey), 0);
    }

    function test_Session_SharesNonceWithDirectSignatures() public {
        _registerSession(user, userPk, sessionKey, 3, 1);
        assertTrue(_sessInc(sessionPk, user)); // nonce 0 via session
        assertTrue(_relayInc(relayer, user, userPk)); // nonce 1 directly
        assertTrue(_sessInc(sessionPk, user)); // nonce 2 via session
        assertEq(fwd.nonces(user), 3);
        assertEq(counter.value(), 3);
        // a request signed earlier by the session key with a stale nonce is dead
        QMSForwarder.ForwardRequest memory q = _sessReq(user, _inc());
        q.nonce = 0;
        _sessFail(QMSForwarder.InvalidNonce.selector, sessionPk, q);
    }

    function test_Session_ReplayOfSessionRequestFails() public {
        _registerSession(user, userPk, sessionKey, 3, 1);
        QMSForwarder.ForwardRequest memory q = _sessReq(user, _inc());
        bytes memory sig = _sign(sessionPk, q);
        _exec(relayer, q, sig);
        vm.expectRevert(QMSForwarder.InvalidNonce.selector);
        _exec(relayer, q, sig);
        assertEq(sessions.getSession(user, sessionKey).used, 1);
    }

    function test_Session_MaxCallsEnforced() public {
        _registerSession(user, userPk, sessionKey, 2, 1);
        assertTrue(_sessInc(sessionPk, user));
        assertTrue(_sessInc(sessionPk, user));
        assertFalse(sessions.isSessionValid(user, sessionKey));
        QMSForwarder.ForwardRequest memory q = _sessReq(user, _inc());
        _sessFail(SessionManager.InvalidSession.selector, sessionPk, q);
        assertEq(counter.value(), 2);
        assertEq(sessions.getSession(user, sessionKey).used, 2);
    }

    function test_Session_Expiry() public {
        _registerSession(user, userPk, sessionKey, 5, 1);
        uint256 exp = sessions.getSession(user, sessionKey).expiry;
        vm.warp(exp - 1);
        assertTrue(_sessInc(sessionPk, user)); // last valid second
        vm.warp(exp);
        QMSForwarder.ForwardRequest memory q = _sessReq(user, _inc());
        q.deadline = uint48(exp + 1 hours);
        _sessFail(SessionManager.InvalidSession.selector, sessionPk, q);
        assertFalse(sessions.isSessionValid(user, sessionKey));
        // the user's own signature is unaffected by session expiry
        assertTrue(_relayInc(relayer, user, userPk));
    }

    function test_Session_RevokedDirectly() public {
        _registerSession(user, userPk, sessionKey, 5, 1);
        assertTrue(_sessInc(sessionPk, user));
        QMSForwarder.ForwardRequest memory q = _sessReq(user, _inc());
        bytes memory sig = _sign(sessionPk, q); // signed BEFORE the revocation
        vm.expectEmit(true, true, false, true, address(sessions));
        emit SessionManager.SessionRevoked(user, sessionKey, 0);
        vm.prank(user);
        sessions.revokeSession(sessionKey);
        assertTrue(sessions.getSession(user, sessionKey).revoked);
        assertFalse(sessions.isSessionValid(user, sessionKey));
        assertEq(sessions.revokeNonces(user), 1);
        vm.expectRevert(SessionManager.InvalidSession.selector);
        _exec(relayer, q, sig);
        assertEq(counter.value(), 1);
    }

    function test_Session_RevokeOnlyByOwnerOfSession() public {
        _registerSession(user, userPk, sessionKey, 5, 1);
        vm.prank(stranger); // stranger has no session under this key
        vm.expectRevert(SessionManager.InvalidSession.selector);
        sessions.revokeSession(sessionKey);
        vm.prank(sessionKey);
        vm.expectRevert(SessionManager.InvalidSession.selector);
        sessions.revokeSession(sessionKey);
        assertTrue(sessions.isSessionValid(user, sessionKey));
        vm.prank(user);
        vm.expectRevert(SessionManager.InvalidSession.selector);
        sessions.revokeSession(sessionKey2); // unknown session
    }

    function test_Session_RevokedBySignature() public {
        _registerSession(user, userPk, sessionKey, 5, 1);
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signRevoke(userPk, user, sessionKey, sessions.revokeNonces(user), deadline);
        vm.expectEmit(true, true, false, true, address(sessions));
        emit SessionManager.SessionRevoked(user, sessionKey, 0);
        vm.prank(stranger); // a relayer/third party submits the user's signed revocation
        sessions.revokeSessionWithSig(user, sessionKey, deadline, sig);
        assertFalse(sessions.isSessionValid(user, sessionKey));
        assertEq(sessions.revokeNonces(user), 1);
        QMSForwarder.ForwardRequest memory q = _sessReq(user, _inc());
        _sessFail(SessionManager.InvalidSession.selector, sessionPk, q);
        // replaying the same signed revocation fails (nonce moved on)
        vm.expectRevert(SessionManager.InvalidSignature.selector);
        sessions.revokeSessionWithSig(user, sessionKey, deadline, sig);
    }

    function test_Revert_RevokeBySignature_BadInputs() public {
        _registerSession(user, userPk, sessionKey, 5, 1);
        uint256 deadline = block.timestamp + 1 hours;
        uint256 n = sessions.revokeNonces(user);
        bytes memory good = _signRevoke(userPk, user, sessionKey, n, deadline);
        bytes memory wrongKey = _signRevoke(user2Pk, user, sessionKey, n, deadline);
        bytes memory wrongNonce = _signRevoke(userPk, user, sessionKey, n + 1, deadline);
        vm.expectRevert(SessionManager.InvalidSignature.selector);
        sessions.revokeSessionWithSig(user, sessionKey, deadline, wrongKey);
        vm.expectRevert(SessionManager.InvalidSignature.selector);
        sessions.revokeSessionWithSig(user, sessionKey, deadline, wrongNonce);
        vm.expectRevert(SessionManager.InvalidSignature.selector);
        sessions.revokeSessionWithSig(user, sessionKey2, deadline, good); // signed for another key
        vm.expectRevert(SessionManager.InvalidSignature.selector);
        sessions.revokeSessionWithSig(address(0), sessionKey, deadline, good);
        bytes memory late = _signRevoke(userPk, user, sessionKey, n, block.timestamp - 1);
        vm.expectRevert(SessionManager.SignatureExpired.selector);
        sessions.revokeSessionWithSig(user, sessionKey, block.timestamp - 1, late);
        assertTrue(sessions.isSessionValid(user, sessionKey));
    }

    function test_Session_CannotCallOutsideAllowedTargetOrSelector() public {
        _registerSession(user, userPk, sessionKey, 9, 1); // only counter.increment
        // sponsor allowlists more calls: the SPONSOR's allowlist is not enough for a SESSION
        vm.startPrank(sponsor);
        registry.setTarget(appId, address(counter2), true);
        registry.setSelector(appId, address(counter2), INC, true);
        vm.stopPrank();
        QMSForwarder.ForwardRequest memory q = _sessReq(user, abi.encodeCall(GaslessCounter.setValue, (9)));
        _sessFail(SessionManager.InvalidSession.selector, sessionPk, q); // other selector
        q = _sessReq(user, _inc());
        q.to = address(counter2);
        _sessFail(SessionManager.InvalidSession.selector, sessionPk, q); // other target
        assertEq(counter.value(), 0);
        assertEq(counter2.value(), 0);
        // the user's own key can still do both
        q = _sessReq(user, abi.encodeCall(GaslessCounter.setValue, (9)));
        (bool ok,) = _exec(relayer, q, _sign(userPk, q));
        assertTrue(ok);
        assertEq(counter.value(), 9);
    }

    function test_Session_CannotSendValue() public {
        _registerSession(user, userPk, sessionKey, 9, 1);
        QMSForwarder.ForwardRequest memory q = _sessReq(user, _inc());
        q.value = 1;
        bytes memory sig = _sign(sessionPk, q);
        vm.expectRevert(QMSForwarder.ValueMismatch.selector);
        _exec(relayer, q, sig);
        assertEq(sessions.getSession(user, sessionKey).used, 0, "rejected value request does not consume session call");
        assertEq(fwd.nonces(user), 0, "rejected value request does not consume nonce");
    }

    function test_Session_BoundToAppAndUser() public {
        _setupApp2();
        _registerSession(user, userPk, sessionKey, 9, 1); // registered for appId
        QMSForwarder.ForwardRequest memory q = _sessReq(user, _inc());
        q.appId = appId2;
        bytes memory sig = _sign(sessionPk, q);
        vm.expectRevert(SessionManager.InvalidSession.selector);
        _exec(relayer2, q, sig); // other app
        q = _sessReq(user2, _inc());
        _sessFail(SessionManager.InvalidSession.selector, sessionPk, q); // other user's funds/identity
        q = _sessReq(user, _inc());
        _sessFail(SessionManager.InvalidSession.selector, sessionPk2, q); // unregistered key
    }

    function test_Session_FailedInnerCallStillConsumesCallAndNonce() public {
        _registerSession(user, userPk, sessionKey, 2, 1);
        QMSForwarder.ForwardRequest memory q = _sessReq(user, _inc());
        q.gas = 1_000; // inner call fails
        (bool ok,) = _exec(relayer, q, _sign(sessionPk, q));
        assertFalse(ok);
        assertEq(sessions.getSession(user, sessionKey).used, 1);
        assertEq(fwd.nonces(user), 1);
        assertGt(vault.creditsOf(relayer), 0);
    }

    // ------------------------------------------------------------ session cannot bypass quotas

    function test_Session_MultipleSessionsCannotBypassPerUserQuota() public {
        _setPolicy(ISponsorRegistry.Policy(10, 3, 2_000_000, 10 ether, 300_000, 100 gwei, 0));
        _registerSession(user, userPk, sessionKey, 9, 1);
        _registerSession(user, userPk, sessionKey2, 9, 2);
        assertTrue(_sessInc(sessionPk, user));
        assertTrue(_sessInc(sessionPk2, user));
        assertTrue(_relayInc(relayer, user, userPk));
        // every route (new session key, direct key, either session) now hits the SAME per-user bucket
        QMSForwarder.ForwardRequest memory q = _sessReq(user, _inc());
        _sessFail(QuotaGuard.UserTxQuotaExceeded.selector, sessionPk, q);
        _sessFail(QuotaGuard.UserTxQuotaExceeded.selector, sessionPk2, q);
        _sessFail(QuotaGuard.UserTxQuotaExceeded.selector, userPk, q);
        (, uint256 u,,) = quota.usage(appId, user, DAY0 / 1 days);
        assertEq(u, 3);
        // a third session key registered later does not help either
        address sk3 = makeAddr("sk3");
        (address[] memory ts, bytes4[] memory ss) = _perms(address(counter), INC);
        ISessionManager.SessionAuthorization memory a = _auth(user, sk3, appId, ts, ss, _expiry(), 9, 3);
        sessions.registerSession(a, ts, ss, _signAuth(userPk, a));
        assertTrue(sessions.isSessionValid(user, sk3));
    }

    function test_Session_MultipleRelayersAndSessionsCannotBypassAppQuota() public {
        _setPolicy(ISponsorRegistry.Policy(3, 3, 2_000_000, 10 ether, 300_000, 100 gwei, 0));
        vm.prank(sponsor);
        registry.setRelayer(appId, relayer2, true);
        _registerSession(user, userPk, sessionKey, 9, 1);
        _registerSession(user2, user2Pk, sessionKey2, 9, 2);
        assertTrue(_sessInc(sessionPk, user)); // relayer 1
        QMSForwarder.ForwardRequest memory q = _sessReq(user2, _inc());
        (bool ok,) = _exec(relayer2, q, _sign(sessionPk2, q)); // relayer 2
        assertTrue(ok);
        assertTrue(_relayInc(relayer2, user3, user3Pk));
        // app bucket (3) is spent: no relayer / session / user combination can add a 4th
        q = _sessReq(user, _inc());
        bytes memory sig = _sign(sessionPk, q);
        vm.expectRevert(QuotaGuard.AppTxQuotaExceeded.selector);
        _exec(relayer, q, sig);
        vm.expectRevert(QuotaGuard.AppTxQuotaExceeded.selector);
        _exec(relayer2, q, sig);
        assertEq(counter.value(), 3);
    }
}

library SponsorVaultSel {
    bytes4 internal constant CLAIM = bytes4(keccak256("claimCredits(address)"));
}
