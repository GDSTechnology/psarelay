# Attachments: files from ChatGPT (and Base64) to tickets, projects and tasks

`autotask_create_ticket_attachment`, `autotask_create_project_attachment` and `autotask_create_task_attachment`
share one ingestion path (`src/services/attachment-ingest.ts`). Each call gives exactly one source:

| Source | Shape | Who uses it |
|---|---|---|
| `file` | `{ download_url, file_id, mime_type?, file_name? }` | ChatGPT: a file or photo the user uploaded in the conversation |
| `files` | array of the same, at most 10 | ChatGPT: several uploads in one call |
| `data` | Base64 string (+ `title` as the file name) | n8n, scripts, any caller that has the bytes (unchanged) |

## The transport contract (Phase 0)

**Documented by OpenAI** (Apps SDK reference, "Define file inputs", read 2026-12-04):

- A tool lists its file fields in its descriptor's `_meta`: `"openai/fileParams": ["file", "files"]`.
- For each listed field ChatGPT sends `{ download_url, file_id, mime_type?, file_name? }`. It always sends
  `download_url` and `file_id`; it may leave out the other two.
- The schema of a listed field must be a file object, or an array of them, that declares all four properties, with
  `download_url` and `file_id` required. PSArelay's schema does exactly that (`OPENAI_FILE_SCHEMA` in
  `tool.definitions.ts`).

**Not documented, so still to be confirmed with a real ChatGPT test:**

- whether the download URL needs any header (PSArelay sends none, and never sends its own credentials);
- how long the URL lives and whether it can be reused;
- which ChatGPT surfaces pass files (web, desktop, mobile; developer-mode connector vs app);
- whether images pasted into the chat count as uploaded files.

What does NOT work, and why the incident on 2026-12-04 failed: an image handle, a `sediment://` or `file_…` id,
or a sandbox path is not a file. PSArelay can't fetch those, and the tools refuse them (`invalid_file_reference` /
`url_not_allowed`) instead of guessing. The model has to pass the file itself through a file param.

### ChatGPT must see the new schema

ChatGPT only sends files to fields it knows are file params, so its copy of the tool list must include the new
`_meta`. A connector that kept an old tool snapshot (it happened before; see DEPLOY notes) won't. After deploying,
check in ChatGPT that `autotask_create_ticket_attachment` shows a `file` / `files` input. `autotask_execute_tool`
can't carry a file param: the files have to go to the attachment tool directly.

### Test procedure (non-sensitive files, a test ticket)

1. Deploy, then confirm ChatGPT lists `file` / `files` on the three upload tools.
2. Upload one test JPEG in ChatGPT and ask it to attach the file to the test ticket.
3. In the PSArelay log, look for `attachment upload: ticket=<id> source=file` and then `#0 created bytes=<n> sha256=<prefix>`.
   No URL, Base64 or file contents are logged.
4. Compare `bytes` and `sha256` in the tool result with the original file (`Get-FileHash -Algorithm SHA256`).
5. Ask ChatGPT to attach the same file again: the result should be `exists`, with no second attachment.
6. Repeat with six photos in one message (`files`), a PDF, a PNG and a DOCX, and a project and a task.
7. Ask ChatGPT to retry an old upload after an hour: record whether the link still works (`expired_or_denied` if not).

Once that passes, the six photos from the original incident can be attached to their ticket, but only if they are still available in that
conversation. Never substitute other images for them.

## What each file goes through

1. **Source**: exactly one of `file` / `files` / `data`; otherwise the call fails before anything is read
   (`no_source`, `multiple_sources`, `too_many_files`, `invalid_file_reference`).
2. **Bytes**: Base64 is decoded strictly (`invalid_base64`). A file param is downloaded:
   - HTTPS only, no credentials in the URL.
   - Every address the host resolves to must be public. This is checked when connecting, so DNS rebinding can't
     swap in a private address afterwards.
   - At most 3 redirects, each checked the same way.
   - 30 s timeout. The download stops once it passes 3 MB.
   - Optional host allow-list: `MCP_ATTACHMENT_URL_HOSTS` (comma-separated; `*.example.com` covers subdomains).
     Unset, any public HTTPS host is allowed.
   - HTTP 401 / 403 / 404 / 410 → `expired_or_denied` (upload the file again).
3. **Limit**: 3 MB decoded (3,145,728 bytes), the limit Autotask's create path enforces; exactly 3 MB is accepted
   (`too_large` above). Files are never resized or recompressed.
4. **Type**: read from the file's own signature (JPEG, PNG, GIF, WebP, HEIC, TIFF, BMP, PDF, zip-based Office
   files, OLE .doc / .xls / .msg). A declared type that contradicts the contents is refused (`type_mismatch`).
   Programs and scripts are refused by signature or extension (`blocked_type`: .exe, .dll, .msi, .bat, .cmd,
   .ps1, .vbs, .js, .jar, .sh, …).
5. **Name**: folders, control and reserved characters are removed; the name is cut to 200 characters; an
   extension is added from the type when it's missing.
6. **Already attached?** One listing of the parent's attachments (up to 500). A file with the same name and byte
   size is reported as `exists` and not uploaded again. The same bytes twice in one call give
   `duplicate_in_request`. `allowDuplicate: true` turns both checks off.
7. **Create**, then **read back** the attachment's metadata and compare its size: `verified` with `size_match`,
   `size_mismatch` (reported with `verification_failed`) or `not_readable_yet` (Autotask read lag; not a failure).
8. **A create that errors** is followed by a second listing. If the file is there (the write landed but the reply
   was lost), it is reported as created (`reconciled_after_error`), never uploaded twice. Otherwise it fails with
   `upstream_failed`. Throttling and retries of the Autotask call itself stay with the HTTP client.

A batch reports each file separately (`files[]`). A failed file never undoes the others, and the call is an error
only when every file failed. The result keeps the old single-file fields (`id`, `entityType`, `parentType`,
`parentId`) for existing callers.

Visibility: `publish` 1 = All Autotask Users (the default, as before), 2 = Internal Users Only. Not yet checked
against this tenant: what each value hides from co-managed users and the client portal.

## Audit

Every upload is a write, so it appears in the operation log (`autotask_get_operations`, MCP-007) with the
caller, tool, parent and created ids. The server log keeps the parent, source kind, status, byte count and the
first 12 characters of the SHA-256 for each file.
