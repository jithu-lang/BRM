"""/api/auth/*  sign-in, token refresh, sign-out, sessions, users."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Request, Response

from app.core.config import get_settings
from app.core.database import get_db
from app.core.rate_limit import check_limit, client_ip, rate_limit, reset_limit
from app.modules.auth import service
from app.modules.auth.dependencies import admin_only, get_current_user
from app.modules.auth.models import User
from app.modules.auth.schemas import (
    LoginIn, PasswordChangeIn, SessionOut, TokenOut, UserCreateIn, UserOut, UserUpdateIn,
)
from app.modules.auth.service import CurrentUser, IssuedTokens

router = APIRouter(prefix="/api/auth", tags=["Auth"])
NO_STORE = {"Cache-Control": "no-store"}


def _user_out(user: User) -> UserOut:
    return UserOut(id=user.id, username=user.username, full_name=user.full_name, role=user.role,
                   is_active=user.is_active, last_login_at=user.last_login_at, created_at=user.created_at)


def _set_refresh_cookie(response: Response, token: str) -> None:
    settings = get_settings()
    response.set_cookie(
        settings.refresh_cookie_name, token,
        max_age=settings.refresh_token_days * 86400,
        httponly=True, secure=settings.cookie_secure, samesite="strict", path="/api/auth",
    )


def _clear_refresh_cookie(response: Response) -> None:
    settings = get_settings()
    response.delete_cookie(settings.refresh_cookie_name, path="/api/auth",
                           httponly=True, secure=settings.cookie_secure, samesite="strict")


def _token_response(response: Response, tokens: IssuedTokens) -> TokenOut:
    _set_refresh_cookie(response, tokens.refresh_token)
    response.headers.update(NO_STORE)
    return TokenOut(access_token=tokens.access_token, expires_in=tokens.expires_in, user=_user_out(tokens.user))


@router.post("/login", response_model=TokenOut)
def login(payload: LoginIn, request: Request, response: Response, db=Depends(get_db)):
    ip = client_ip(request)
    check_limit("login_ip", f"ip:{ip}")
    check_limit("login_ip_user", f"{ip}:{payload.username.strip().lower()}")
    tokens = service.login(db, payload.username, payload.password, payload.role, ip, request.headers.get("user-agent"))
    reset_limit("login_ip_user", f"{ip}:{payload.username.strip().lower()}")
    return _token_response(response, tokens)


@router.post("/refresh", response_model=TokenOut, dependencies=[Depends(rate_limit("refresh"))])
def refresh(request: Request, response: Response, db=Depends(get_db)):
    token = request.cookies.get(get_settings().refresh_cookie_name)
    tokens = service.refresh(db, token, client_ip(request), request.headers.get("user-agent"))
    return _token_response(response, tokens)


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response, db=Depends(get_db)):
    """Works with an expired access token too: the refresh cookie identifies the session."""
    actor = None
    try:
        actor = get_current_user(request, db).actor
    except Exception:  # expired / missing access token: the cookie is enough to sign out
        pass
    service.logout(db, request.cookies.get(get_settings().refresh_cookie_name), actor,
                   client_ip(request), request.headers.get("user-agent"))
    _clear_refresh_cookie(response)
    response.status_code = 204
    return response


@router.get("/me", response_model=UserOut)
def me(user: CurrentUser = Depends(get_current_user), db=Depends(get_db)):
    return _user_out(db.get(User, user.id))


@router.post("/password", status_code=204)
def change_password(payload: PasswordChangeIn, user: CurrentUser = Depends(get_current_user), db=Depends(get_db),
                    _=Depends(rate_limit("admin"))):
    service.change_own_password(db, user, payload.current_password, payload.new_password)
    return Response(status_code=204)


@router.get("/sessions", response_model=list[SessionOut])
def my_sessions(user: CurrentUser = Depends(get_current_user), db=Depends(get_db)):
    return [
        SessionOut(id=s.id, created_at=s.created_at, last_used_at=s.last_used_at, expires_at=s.expires_at,
                   ip=s.ip, user_agent=s.user_agent, current=s.id == user.session_id)
        for s in service.list_sessions(db, user.id)
    ]


@router.delete("/sessions/{session_id}", status_code=204)
def revoke_session(session_id: str, user: CurrentUser = Depends(get_current_user), db=Depends(get_db)):
    service.revoke_session(db, user, session_id)
    return Response(status_code=204)


# ---------------------------------------------------------------------------
# User management (admin)
# ---------------------------------------------------------------------------
@router.get("/users", response_model=list[UserOut])
def list_users(_: CurrentUser = Depends(admin_only), db=Depends(get_db)):
    return [_user_out(u) for u in db.query(User).order_by(User.username).all()]


@router.post("/users", response_model=UserOut, status_code=201, dependencies=[Depends(rate_limit("admin"))])
def create_user(payload: UserCreateIn, admin: CurrentUser = Depends(admin_only), db=Depends(get_db)):
    return _user_out(service.create_user(db, admin.actor, payload.username, payload.password, payload.role,
                                         payload.full_name))


@router.patch("/users/{user_id}", response_model=UserOut, dependencies=[Depends(rate_limit("admin"))])
def update_user(user_id: int, payload: UserUpdateIn, admin: CurrentUser = Depends(admin_only), db=Depends(get_db)):
    return _user_out(service.update_user(db, admin, user_id, payload.model_dump(exclude_unset=True)))
