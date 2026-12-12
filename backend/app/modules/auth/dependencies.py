"""Route guards: get_current_user (any signed-in user) and require_role(...)."""
from __future__ import annotations

import jwt
from fastapi import Depends, HTTPException, Request

from app.core import security
from app.core.database import get_db
from app.modules.auth import service
from app.modules.auth.service import CurrentUser

UNAUTHORIZED = {"WWW-Authenticate": "Bearer"}


def _bearer(request: Request) -> str:
    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise HTTPException(status_code=401, detail="Not signed in.", headers=UNAUTHORIZED)
    return token.strip()


def get_current_user(request: Request, db=Depends(get_db)) -> CurrentUser:
    try:
        claims = security.decode_access_token(_bearer(request))
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Access token expired.", headers=UNAUTHORIZED) from None
    except jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="Invalid access token.", headers=UNAUTHORIZED) from None
    if not service.session_active(db, claims["sid"]):
        raise HTTPException(status_code=401, detail="Your session has ended. Sign in again.", headers=UNAUTHORIZED)
    user = CurrentUser(id=int(claims["sub"]), username=claims.get("name") or "", role=claims.get("role") or "salesperson",
                       session_id=claims["sid"])
    request.state.user = user  # read by the rate limiter and the request audit
    return user


def require_role(*roles: str):
    def check(user: CurrentUser = Depends(get_current_user)) -> CurrentUser:
        if user.role not in roles:
            raise HTTPException(status_code=403, detail="You do not have permission for this action.")
        return user
    return check


# Named guards used by the routers
any_user = get_current_user
can_edit = require_role("manager", "admin")     # uploads, permitted entry changes, carry-forward reruns
admin_only = require_role("admin")               # full reconciliation, users and audit logs
