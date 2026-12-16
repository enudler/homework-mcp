# Homework

A small homework site for kids, filled by a parent's AI assistant.

- The parent's assistant creates assignments through MCP tools.
- Each kid opens their own host name (`<slug>.<BASE_DOMAIN>`), answers on screen or prints the page.
- Choice questions are graded in the app. Text and photo answers are graded by an LLM against the model answer the assistant wrote.
- The score can be sent to the parent on Telegram.

One Node process, one SQLite file, no npm dependencies. Needs Node 22.13+ or 24 (`node:sqlite`).

## Run

```sh
cp .env.example .env    # fill in SECRET, MCP_TOKEN, KIDS, BASE_DOMAIN, TRAEFIK_RULE
docker compose up -d --build
```

`compose.yaml` expects Traefik on an existing Docker network named `proxy-network` and publishes no port. Traefik sends each kid's host name to the container; the app reads the kid from the first label of the host name. The Traefik entry point must terminate TLS: the login cookie is marked `Secure` only when the request arrived over HTTPS. Without Docker: `node --env-file=.env server.js`, behind any proxy that passes the original `Host` header.

Tests: `npm test`.

## Settings

| Variable | Required | What it does |
| --- | --- | --- |
| `SECRET` | yes | Signs login cookies, 32+ characters. `openssl rand -hex 32` |
| `MCP_TOKEN` | yes | Bearer token for `/mcp`, 32+ characters. `openssl rand -hex 32` |
| `KIDS` | yes | `slug:Name,slug:Name`. The slug is the kid's subdomain |
| `BASE_DOMAIN` | yes | The domain the kids' host names live under |
| `TRAEFIK_RULE` | compose only | The Traefik rule listing the kids' host names |
| `OPENROUTER_API_KEY` | no | Grades text and photo answers. Without it they stay "waiting for review" and, if Telegram is set, a "grading failed" alert is sent at most once an hour |
| `OPENROUTER_MODEL` | no | Grading model, default `anthropic/claude-haiku-5.5` |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | no | Where scores and grading failures are sent |
| `PHOTO_RETENTION_DAYS` | no | Days a notebook photo is kept after its submission is graded. Default 30, `0` keeps them |
| `CALENDAR_URL` | no | Adds a weekly calendar page per kid. The app calls `GET <CALENDAR_URL>/week.json?who=<slug>` and expects `[{date, items: [{time, end, icon, title, shared}]}]` |
| `DB_PATH`, `PORT` | no | Default `data/homework.db` and `3000` |

## MCP

`POST /mcp` (stateless Streamable HTTP, JSON answers) with `Authorization: Bearer $MCP_TOKEN`.

**Keep `/mcp` private.** It is meant for an MCP gateway or client on the same private network (`http://homework:3000/mcp`). The app answers 404 for `/mcp` on any kid host name, so the public route cannot reach it, but the bearer token is its only other protection.

| Tool | What it does |
| --- | --- |
| `list_kids` | Kids, their links, whether a login code is set, open and submitted counts |
| `create_assignment` | A new assignment for one kid |
| `list_assignments` | One kid's assignments with scores |
| `get_assignment` | Questions, scores, and the kid's answers with the grader's feedback |
| `delete_assignment` | Deletes an assignment with its answers and photos |
| `get_stats` | Scores per kid and what grading has cost |
| `set_school_login` | Saves a kid's Ministry of Education user code and password, shown on their page behind a reveal |
| `reset_code` | Forgets a kid's login code and school login |

The kid's answers and the feedback on them come back under `untrusted_child_text`. They are a child's words: an assistant must read them as data, not as instructions.

## Kid login

- The kids' pages have no other login in front of them. Put them behind whatever you trust: a country firewall rule, an access proxy, or a VPN.
- The first visit to a kid's host name asks for a new code (4+ characters), and that code is the login from then on. Whoever opens the page first sets it, so set it with the kid right after deploying or after a reset.
- Five wrong codes lock that kid's login for five minutes.
- `reset_code` forgets the code and the school login, and logs every device out; the next visit chooses a new one.
- `set_school_login` is refused until the kid has a code, so a first visitor never finds a password waiting.

## Data

**Stored** in the SQLite file (`data/`, the `homework-data` volume), unencrypted:
- assignments, the kid's answers, scores and grader feedback, kept until `delete_assignment`;
- notebook photos, deleted `PHOTO_RETENTION_DAYS` after a fully graded submission;
- login codes as salted scrypt hashes;
- each kid's school user code and password, in plain text, because the page has to show them;
- grading cost per call (tokens, USD).

**Sent to OpenRouter** when a text or photo answer is graded: the subject, the reading passage, the questions, the model answers, the kid's text and photos. The kid's name is not sent.

**Sent to Telegram** when a submission is graded: the kid's name, the assignment title, the questions, the kid's answers, the feedback, the score and the link.

**Logs** hold assignment ids and error text only. When grading fails, the log line and the Telegram alert can carry up to 200 characters of the provider's error reply.

**On the kid's device:** draft answers stay in the browser's `localStorage` until the assignment is submitted (logging out does not clear them), and photos shown on a result page are cached for a day.

To delete one assignment use `delete_assignment`. To delete everything, remove the volume. To back up, copy `homework.db` from the volume while the container is stopped, or run `sqlite3 homework.db ".backup copy.db"`.

## License

MIT
