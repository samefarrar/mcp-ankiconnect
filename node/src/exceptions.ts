/**
 * Error classes, kept apart from the wrapper in errors.ts so the client and
 * the launcher can import them without an import cycle.
 *
 * The tool wrapper maps each class to a different SYSTEM_ERROR text, exactly
 * as `_run_tool` in server.py maps Python's exception classes.
 */

/** The client cannot connect to AnkiConnect after retries. */
export class AnkiConnectionError extends Error {
  override name = "AnkiConnectionError";
}

/**
 * Anki is closed and could not (or may not) be opened. The message is
 * complete and user-facing, so the tool wrapper shows it verbatim.
 */
export class AnkiLaunchError extends AnkiConnectionError {
  override name = "AnkiLaunchError";
}

/**
 * Python's ValueError: AnkiConnect reported an error, its reply was not
 * JSON, or a tool rejected an argument. Throw this where the Python raises
 * ValueError, so the wrapper produces the same SYSTEM_ERROR text.
 */
export class ValueError extends Error {
  override name = "ValueError";
}

/**
 * Python's RuntimeError: the HTTP request failed in a way that is not a lost
 * connection (an HTTP error status, an unexpected transport error). Callers
 * that catch Python's `(ValueError, RuntimeError)` catch exactly these two.
 */
export class RuntimeError extends Error {
  override name = "RuntimeError";
}
