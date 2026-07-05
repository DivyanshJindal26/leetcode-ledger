"""LC Ledger backend: static site + email/password accounts + per-user progress.

SQLite at DB_PATH (default ../data/ledger.db). No email verification by design —
accounts exist so a handful of friends can keep separate progress.
"""
import hashlib
import hmac
import os
import re
import secrets
import sqlite3
import time

from flask import Flask, g, jsonify, request, send_from_directory

BASE = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.join(os.path.dirname(BASE), "site")
DB_PATH = os.environ.get("DB_PATH", os.path.join(os.path.dirname(BASE), "data", "ledger.db"))
COOKIE = "lcledger"
SESSION_DAYS = 90

app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = 4 * 1024 * 1024  # progress imports stay small


def db():
    if "db" not in g:
        conn = sqlite3.connect(DB_PATH)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA foreign_keys=ON")
        g.db = conn
    return g.db


@app.teardown_appcontext
def close_db(_exc):
    conn = g.pop("db", None)
    if conn is not None:
        conn.close()


def init_db():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY,
            email TEXT NOT NULL UNIQUE,
            pw_salt BLOB NOT NULL,
            pw_hash BLOB NOT NULL,
            created INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (
            token TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS progress (
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            slug TEXT NOT NULL,
            done INTEGER NOT NULL DEFAULT 0,
            rating INTEGER NOT NULL DEFAULT 0,
            how TEXT NOT NULL DEFAULT '',
            at INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (user_id, slug)
        );
    """)
    conn.commit()
    conn.close()


def hash_pw(password, salt):
    return hashlib.scrypt(password.encode(), salt=salt, n=2 ** 14, r=8, p=1)


def current_user():
    token = request.cookies.get(COOKIE)
    if not token:
        return None
    row = db().execute(
        "SELECT u.id, u.email, s.created FROM sessions s JOIN users u ON u.id = s.user_id"
        " WHERE s.token = ?", (token,)).fetchone()
    if row is None:
        return None
    if time.time() - row["created"] > SESSION_DAYS * 86400:
        db().execute("DELETE FROM sessions WHERE token = ?", (token,))
        db().commit()
        return None
    return row


def start_session(resp, user_id):
    token = secrets.token_urlsafe(32)
    db().execute("INSERT INTO sessions (token, user_id, created) VALUES (?, ?, ?)",
                 (token, user_id, int(time.time())))
    db().commit()
    resp.set_cookie(COOKIE, token, max_age=SESSION_DAYS * 86400,
                    httponly=True, samesite="Lax")
    return resp


def bad(msg, code=400):
    return jsonify({"error": msg}), code


@app.post("/api/register")
def register():
    body = request.get_json(silent=True) or {}
    email = (body.get("email") or "").strip().lower()
    password = body.get("password") or ""
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        return bad("Enter a valid email address.")
    if len(password) < 6:
        return bad("Password needs at least 6 characters.")
    salt = secrets.token_bytes(16)
    try:
        cur = db().execute(
            "INSERT INTO users (email, pw_salt, pw_hash, created) VALUES (?, ?, ?, ?)",
            (email, salt, hash_pw(password, salt), int(time.time())))
        db().commit()
    except sqlite3.IntegrityError:
        return bad("That email is already registered — log in instead.", 409)
    return start_session(jsonify({"email": email}), cur.lastrowid)


@app.post("/api/login")
def login():
    body = request.get_json(silent=True) or {}
    email = (body.get("email") or "").strip().lower()
    password = body.get("password") or ""
    row = db().execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
    if row is None or not hmac.compare_digest(row["pw_hash"], hash_pw(password, row["pw_salt"])):
        return bad("Email or password is wrong.", 401)
    return start_session(jsonify({"email": email}), row["id"])


@app.post("/api/logout")
def logout():
    token = request.cookies.get(COOKIE)
    if token:
        db().execute("DELETE FROM sessions WHERE token = ?", (token,))
        db().commit()
    resp = jsonify({"ok": True})
    resp.delete_cookie(COOKIE)
    return resp


@app.get("/api/me")
def me():
    user = current_user()
    if user is None:
        return bad("Not logged in.", 401)
    return jsonify({"email": user["email"]})


@app.get("/api/progress")
def get_progress():
    user = current_user()
    if user is None:
        return bad("Not logged in.", 401)
    rows = db().execute(
        "SELECT slug, done, rating, how, at FROM progress WHERE user_id = ?",
        (user["id"],)).fetchall()
    return jsonify({r["slug"]: {"done": r["done"], "r": r["rating"],
                                "how": r["how"], "at": r["at"]} for r in rows})


@app.post("/api/progress")
def set_progress():
    """Batch upsert: { slug: {done,r,how,at} | null } — null deletes the row."""
    user = current_user()
    if user is None:
        return bad("Not logged in.", 401)
    body = request.get_json(silent=True)
    if not isinstance(body, dict) or len(body) > 10000:
        return bad("Send an object of slug -> record.")
    conn = db()
    for slug, rec in body.items():
        if not isinstance(slug, str) or len(slug) > 200:
            return bad("Bad slug.")
        if rec is None:
            conn.execute("DELETE FROM progress WHERE user_id = ? AND slug = ?",
                         (user["id"], slug))
            continue
        if not isinstance(rec, dict):
            return bad("Bad record for " + slug)
        done = 1 if rec.get("done") else 0
        rating = rec.get("r")
        rating = rating if isinstance(rating, int) and 0 <= rating <= 5 else 0
        how = rec.get("how")
        how = how if how in ("", "self", "peek") else ""
        at = rec.get("at")
        at = at if isinstance(at, (int, float)) and at >= 0 else 0
        conn.execute(
            "INSERT INTO progress (user_id, slug, done, rating, how, at)"
            " VALUES (?, ?, ?, ?, ?, ?)"
            " ON CONFLICT(user_id, slug) DO UPDATE SET"
            " done = excluded.done, rating = excluded.rating,"
            " how = excluded.how, at = excluded.at",
            (user["id"], slug, done, rating, how, int(at)))
    conn.commit()
    return jsonify({"ok": True, "saved": len(body)})


@app.get("/")
def index():
    return send_from_directory(SITE, "index.html")


@app.get("/<path:path>")
def static_files(path):
    return send_from_directory(SITE, path)


init_db()

if __name__ == "__main__":
    app.run(host="127.0.0.1", port=8321, debug=False)
