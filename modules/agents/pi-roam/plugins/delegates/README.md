# Delegates

Start private Coding sessions from the `roam` CLI, Grok Bot and ChatGPT. Pi keeps one owner and labels messages by source. Delegates uses the project's normal agent, folder and instructions. The Antigravity provider currently refuses plugin messages. Choose a provider that accepts them.

## Local CLI

`roam sessions` lists regular and delegated Pi sessions. Use `roam sessions .` for the current project or add `--delegated` to see only sessions that support `send`, `show`, `wait` and `stop`.

Run `roam projects` to find a project by ID, name or local folder. `roam start . "Review this project"` prints a session ID. Use `roam show ID`, `roam send ID "Continue" --wait`, `roam stop ID` or `roam sessions`. Use `-` for stdin, `--json` for scripts and `--request-id` to repeat an interrupted request. `roam wait ID SUBMISSION` waits for one specific reply. The CLI uses the owner's private `server.sock` and never starts Pi.

## Remote clients

Open Global settings, then This Pi → Delegates. Copy the MCP address. Both clients can start agents in any project and share delegated sessions, including those started from the CLI. Other sessions are excluded from this interface. This is not a sandbox. Agents can run commands, search other conversations and access your files. Only pair trusted clients. Revoke blocks new requests but does not stop work already underway.

- Grok Bot: connect the tailnet, add a Remote HTTPS connector, create a token and paste the copied value (including `Bearer `) into the `Authorization` header. Pi keeps only a hash. Revoke and create another token if lost.
- ChatGPT: use a Secure MCP Tunnel targeting the private HTTPS MCP address. Choose OAuth with Client ID Metadata Documents and public client authentication (`none`). Get a code in Delegates and enter it on Pi's sign-in page within 10 minutes. Your browser must also be able to reach Pi's private address. The tunnel needs separate setup in OpenAI's Platform settings. Don't publish the whole Pi.

Use `list_projects`, `list_sessions`, `start_session`, `send_message`, `get_session` and `stop_session`. Supply a unique `request_id` per instruction. Use the same ID only for retries. Poll `get_session` with both IDs and `wait_seconds` up to 20. A busy session rejects new messages. Stop affects the entire current main turn, including manual work. After a crash during creation, check Pi for an incomplete session before issuing a new request ID.

The MCP protocol, OAuth handlers, sign-in page and test clients adapt [KthKuang/pi-roam-delegates 0.2.0](https://github.com/KthKuang/pi-roam-delegates/tree/69454bfecd07c6f3578d285c74e15d3709368600). See `LICENSE` and `THIRD_PARTY_NOTICES`.
