"""Create a user from the command line (the first admin, or a lost-password reset).

    cd backend
    python -m scripts.create_admin                 # asks for username / password, role admin
    python -m scripts.create_admin --role accountant
    python -m scripts.create_admin --reset alice   # set a new password for an existing user
"""
import argparse
import getpass
import sys

from fastapi import HTTPException

from app.core import security
from app.core.database import SessionLocal
from app.modules.audit.service import Actor
from app.modules.auth import service
from app.modules.auth.service import revoke_all


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--role", default="admin", choices=["viewer", "accountant", "admin"])
    parser.add_argument("--reset", metavar="USERNAME", help="reset the password of an existing user")
    args = parser.parse_args()
    db = SessionLocal()
    try:
        username = args.reset or input("Username: ").strip()
        password = getpass.getpass("Password (10+ chars, upper, lower, digit): ")
        if password != getpass.getpass("Repeat password: "):
            print("Passwords do not match.")
            return 1
        if args.reset:
            user = service.find_user(db, username)
            if user is None:
                print("No such user.")
                return 1
            problem = security.validate_password_strength(password)
            if problem:
                print(problem)
                return 1
            user.password_hash = security.hash_password(password)
            revoke_all(db, user.id, reason="password_reset_cli")
            db.commit()
            print(f"Password of '{user.username}' was reset; their sessions were signed out.")
        else:
            user = service.create_user(db, Actor(username="cli"), username, password, role=args.role)
            print(f"Created {user.role} '{user.username}'.")
        return 0
    except HTTPException as exc:
        print(exc.detail)
        return 1
    finally:
        db.close()


if __name__ == "__main__":
    sys.exit(main())
