import asyncio
import json
import logging
import os
import time
from enum import Enum
from typing import Any, Protocol

import httpx

try:
    from mcp_ankiconnect.config import (
        ANKI_CONNECT_URL,
        ANKI_CONNECT_VERSION,
        TIMEOUTS,
        TimeoutConfig,  # Import TimeoutConfig
    )
except ImportError:
    # Attempt to import TimeoutConfig from config if the primary import fails
    try:
        from config import (
            ANKI_CONNECT_URL,
            ANKI_CONNECT_VERSION,
            TIMEOUTS,
            TimeoutConfig,  # Import TimeoutConfig
        )
    except ImportError:
        # Handle cases where config.py might not define TimeoutConfig directly
        # or provide a fallback if necessary. This might indicate a setup issue.
        # For now, we assume TimeoutConfig is available via one of the paths.
        # If TimeoutConfig is defined *within* config.py, this structure is fine.
        # If it's imported *into* config.py, ensure the original source is in sys.path.
        # Re-raising might be appropriate if TimeoutConfig is essential and missing.
        raise ImportError("Could not import AnkiConnect configuration including TimeoutConfig.")


from pydantic import BaseModel, Field

logger = logging.getLogger(__name__)

# --- Custom Exception ---
class AnkiConnectionError(Exception):
    """Raised when the client cannot connect to the AnkiConnect server after retries."""
# --- End Custom Exception ---

class AnkiAction(str, Enum):
    DECK_NAMES = "deckNames"
    FIND_CARDS = "findCards"
    CARDS_INFO = "cardsInfo"
    ANSWER_CARDS = "answerCards"
    MODEL_NAMES = "modelNames"
    MODEL_FIELD_NAMES = "modelFieldNames"
    ADD_NOTE = "addNote"
    FIND_NOTES = "findNotes"
    NOTES_INFO = "notesInfo"
    STORE_MEDIA_FILE = "storeMediaFile"
    # --- edit / inspect additions ---
    UPDATE_NOTE_FIELDS = "updateNoteFields"
    ADD_TAGS = "addTags"
    REMOVE_TAGS = "removeTags"
    SUSPEND = "suspend"
    UNSUSPEND = "unsuspend"
    ARE_SUSPENDED = "areSuspended"
    CHANGE_DECK = "changeDeck"
    SET_DUE_DATE = "setDueDate"
    FORGET_CARDS = "forgetCards"
    RELEARN_CARDS = "relearnCards"
    GET_REVIEWS_OF_CARDS = "getReviewsOfCards"
    CARD_REVIEWS = "cardReviews"
    # --- feature-parity additions ---
    MULTI = "multi"
    SET_SPECIFIC_VALUE_OF_CARD = "setSpecificValueOfCard"
    DELETE_NOTES = "deleteNotes"
    GET_TAGS = "getTags"
    CREATE_DECK = "createDeck"
    SYNC = "sync"
    GET_NUM_CARDS_REVIEWED_BY_DAY = "getNumCardsReviewedByDay"
    RETRIEVE_MEDIA_FILE = "retrieveMediaFile"
    GUI_CURRENT_CARD = "guiCurrentCard"
    GUI_SELECTED_NOTES = "guiSelectedNotes"

def _card_value_error(result: Any, error: str | None) -> str | None:
    """Read setSpecificValueOfCard's reply: one `true` or `[false, msg]` per key.

    Every key is checked, so a failure on a later key (factor after ivl) is
    not lost.
    """
    if error is not None:
        return error
    if result is False:
        return "invalid request"
    if not isinstance(result, list):
        return None
    failures = [
        str(r[1]) if isinstance(r, list) and len(r) > 1 else str(r)
        for r in result
        if r is not True
    ]
    return "; ".join(failures) or None


class AnkiConnectResponse(BaseModel):
    result: Any
    error: str | None = None

class AnkiConnectRequest(BaseModel):
    action: AnkiAction
    version: int = 6
    params: dict = Field(default_factory=dict)

    # Use model_dump for Pydantic v2+
    def to_dict(self):
        return self.model_dump(exclude_unset=True)


class Recoverer(Protocol):
    """Something that can bring a refused AnkiConnect back (see launcher.py)."""

    async def recover(self, base_url: str) -> bool: ...


class AnkiConnectClient:
    def __init__(
        self, base_url: str = ANKI_CONNECT_URL, launcher: Recoverer | None = None
    ):
        self.base_url = base_url
        # Asked once per invoke when the connection is refused; None keeps the
        # plain retry behaviour.
        self._launcher = launcher
        # Ensure TIMEOUTS is correctly passed or use httpx.Timeout object
        # Assuming TIMEOUTS is a NamedTuple like TimeoutConfig(connect=5.0, read=120.0, write=30.0)
        # Check if TIMEOUTS is an instance of the specific TimeoutConfig NamedTuple
        if isinstance(TIMEOUTS, TimeoutConfig): # Check against the specific class
             # Convert NamedTuple to httpx.Timeout object
             timeout_config = httpx.Timeout(TIMEOUTS.connect, read=TIMEOUTS.read, write=TIMEOUTS.write)
        else:
            # If TIMEOUTS is not the expected NamedTuple, log a warning and use it directly.
            # This assumes it might be a float, dict, or httpx.Timeout object already.
            # Consider adding more specific type checks if needed.
            logger.warning(f"TIMEOUTS config is not a TimeoutConfig NamedTuple (type: {type(TIMEOUTS)}). Using value directly.")
            # Assume it's already in a format httpx understands (like float or httpx.Timeout)
            timeout_config = TIMEOUTS # Or provide a default httpx.Timeout if TIMEOUTS might be invalid

        self.client = httpx.AsyncClient(base_url=base_url, timeout=timeout_config) # Set base_url here
        logger.info(f"Initialized AnkiConnect client with base URL: {self.base_url}")

    async def invoke(self, action: AnkiAction, **params) -> Any: # Use AnkiAction enum
        request = AnkiConnectRequest(
            action=action,
            # version=ANKI_CONNECT_VERSION, # version is now in AnkiConnectRequest default
            params=params
        )
        body = request.to_dict()
        if key := os.environ.get("ANKI_CONNECT_API_KEY"):
            body["key"] = key  # AnkiConnect's apiKey, for a remote Anki

        logger.debug(f"Invoking AnkiConnect action: {action.value} with params: {params}")

        retries = 3
        last_exception = None # Keep track of the last exception for the final error message
        recovered = False

        for attempt in range(retries):
            try:
                response = await self.client.post(
                    "/", # POST to base_url root
                    json=body
                )
                response.raise_for_status() # Check for HTTP 4xx/5xx errors first

                # Successful request, break retry loop
                break
            # --- Catch specific connection errors ---
            except (httpx.ConnectError, httpx.TimeoutException, httpx.NetworkError) as e: # Added NetworkError
                last_exception = e
                if not recovered and await self._recover_refused(e):
                    recovered = True
                    continue  # Anki answers now: resend at once
                logger.warning(f"Attempt {attempt + 1}/{retries} failed for action {action.value}: {e}")
                if attempt == retries - 1:
                    # Raise custom error after all retries failed
                    error_message = (
                        f"Unable to connect to AnkiConnect at {self.base_url} after {retries} attempts. "
                        f"Please ensure Anki is running and the AnkiConnect add-on is installed and enabled. "
                        f"Last error: {last_exception}"
                    )
                    logger.error(error_message)
                    raise AnkiConnectionError(error_message) from last_exception
                # Exponential backoff: 1, 2, 4 seconds
                backoff_time = 2 ** attempt
                logger.info(f"Retrying in {backoff_time} seconds...")
                await asyncio.sleep(backoff_time)
                continue # Go to next retry attempt
            # --- End connection error handling ---
            except httpx.HTTPStatusError as e:
                # Handle non-connection HTTP errors (like 403 Forbidden, 500 Internal Server Error from AnkiConnect)
                logger.error(f"HTTP error invoking {action.value}: Status {e.response.status_code}, Response: {e.response.text}")
                # Reraise as a runtime error, potentially including response body
                raise RuntimeError(f"AnkiConnect request failed with status {e.response.status_code}: {e.response.text}") from e
            except Exception as e:
                 # Catch any other unexpected errors during the request/response cycle
                 logger.exception(f"Unexpected error during AnkiConnect invoke action '{action.value}': {e}")
                 # Reraise as a generic runtime error or a more specific custom error if identifiable
                 raise RuntimeError(f"An unexpected error occurred during the AnkiConnect request: {e}") from e
        else:
             # This else block executes if the loop completed without break (i.e., all retries failed)
             # This should theoretically be covered by the retry == retries - 1 check inside the loop,
             # but adding it for robustness in case of unexpected loop exit.
             if last_exception:
                 error_message = f"AnkiConnect action {action.value} failed after {retries} retries. Last error: {last_exception}"
                 logger.error(error_message)
                 raise AnkiConnectionError(error_message) from last_exception
             else:
                 # Should not happen if loop finishes, but handle defensively
                 error_message = f"AnkiConnect action {action.value} failed after {retries} retries for an unknown reason."
                 logger.error(error_message)
                 raise RuntimeError(error_message)


        # --- Process successful response ---
        try:
            # Decode the JSON response (synchronous in httpx)
            response_data = response.json()

            # Check if the response is the expected dictionary format or just the result
            if isinstance(response_data, dict) and 'result' in response_data and 'error' in response_data:
                # Standard format, validate directly
                anki_response = AnkiConnectResponse.model_validate(response_data)
            else:
                # Assume response_data is the result itself (e.g., a list for deckNames)
                logger.debug(f"Received direct result payload for action {action.value}. Wrapping in AnkiConnectResponse.")
                anki_response = AnkiConnectResponse(result=response_data, error=None)

            if anki_response.error:
                logger.error(f"AnkiConnect API returned error for action {action.value}: {anki_response.error}")
                # This is an error reported by the AnkiConnect API itself
                raise ValueError(f"AnkiConnect error: {anki_response.error}")

            logger.debug(f"AnkiConnect action {action.value} successful.")
            return anki_response.result

        except ValueError as e:
            # Re-raise ValueError (from AnkiConnect errors or JSON parsing issues) directly
            logger.error(f"Error processing AnkiConnect response for action {action.value}: {e}")
            raise
        except Exception as e:
            logger.exception(f"Unexpected error processing AnkiConnect response for {action.value}: {e!s}")
            raise RuntimeError(f"Unexpected error processing AnkiConnect response: {e!s}") from e
        # --- End response processing ---


    async def _recover_refused(self, error: httpx.HTTPError) -> bool:
        """Let the launcher open Anki when nothing listens on the port.

        Only ConnectError means "refused"; a timeout means Anki is running
        but busy, and launching it again would not help.
        """
        if self._launcher is None or not isinstance(error, httpx.ConnectError):
            return False
        return await self._launcher.recover(self.base_url)

    # --- Wrapper methods ---
    # Remove redundant try/except blocks, rely on invoke's error handling
    async def cards_info(self, card_ids: list[int]) -> list[dict]:
        return await self.invoke(AnkiAction.CARDS_INFO, cards=card_ids)

    async def deck_names(self) -> list[str]:
        return await self.invoke(AnkiAction.DECK_NAMES)

    async def find_cards(self, query: str) -> list[int]:
        return await self.invoke(AnkiAction.FIND_CARDS, query=query)

    async def answer_cards(self, answers: list[dict]) -> list[bool]:
        # AnkiConnect expects list of {"cardId": int, "ease": int}
        # Ensure the input format matches or convert here if needed
        if os.environ.get("ANKI_WRITE_LOG"):
            await self._journal(
                "answer_cards",
                await self.invoke(
                    AnkiAction.CARDS_INFO, cards=[a["cardId"] for a in answers]
                ),
            )
        return await self.invoke(AnkiAction.ANSWER_CARDS, answers=answers)

    async def model_field_names(self, model_name: str) -> list[str]:
        return await self.invoke(AnkiAction.MODEL_FIELD_NAMES, modelName=model_name)

    async def model_names(self) -> list[str]:
        return await self.invoke(AnkiAction.MODEL_NAMES)

    async def find_notes(self, query: str) -> list[int]:
        return await self.invoke(AnkiAction.FIND_NOTES, query=query)

    async def add_note(self, note: dict) -> int:
        # Note structure should match AnkiConnect requirements:
        # {"deckName": ..., "modelName": ..., "fields": {...}, "tags": [...], "options": {...}}
        return await self.invoke(AnkiAction.ADD_NOTE, note=note)

    async def notes_info(self, note_ids: list[int]) -> list[dict]:
        return await self.invoke(AnkiAction.NOTES_INFO, notes=note_ids)

    async def store_media_file(
        self,
        filename: str,
        data: str | None = None,
        url: str | None = None,
        path: str | None = None,
    ) -> str:
        """Store a media file in Anki's media folder.

        Provide exactly one of data, url, or path. If multiple are provided,
        AnkiConnect prioritizes: data > path > url.

        Returns the filename as stored by Anki.
        """
        params: dict[str, Any] = {"filename": filename}
        if data is not None:
            params["data"] = data
        if url is not None:
            params["url"] = url
        if path is not None:
            params["path"] = path
        return await self.invoke(AnkiAction.STORE_MEDIA_FILE, **params)

    # --- Edit / inspect wrappers ---
    async def _journal(self, tool: str, before: Any) -> None:
        """Append the state a write is about to replace to ANKI_WRITE_LOG (JSONL), so it can be put back.

        Why: agents may edit cards unattended; snapshots restore the whole
        collection, this restores one note. A failed journal must never block the write.
        """
        path = os.environ.get("ANKI_WRITE_LOG")
        if not path:
            return
        try:
            with open(path, "a", encoding="utf-8") as f:
                f.write(json.dumps({"t": time.time(), "tool": tool, "before": before}) + "\n")
        except OSError as e:
            logger.warning(f"write journal failed: {e}")

    async def _journal_cards(self, tool: str, cards: list[int]) -> None:
        """Journal the cards' current state (deck, due, interval, ease, flags) before a write."""
        if os.environ.get("ANKI_WRITE_LOG") and cards:
            await self._journal(tool, await self.invoke(AnkiAction.CARDS_INFO, cards=list(cards)))

    async def update_note_fields(self, note: dict) -> None:
        """note must be {"id": int, "fields": {field_name: value, ...}}."""
        if os.environ.get("ANKI_WRITE_LOG"):
            await self._journal(
                "update_note_fields",
                await self.invoke(AnkiAction.NOTES_INFO, notes=[note["id"]]),
            )
        return await self.invoke(AnkiAction.UPDATE_NOTE_FIELDS, note=note)

    async def add_tags(self, notes: list[int], tags: str) -> None:
        """`tags` is a space-separated string (AnkiConnect's format)."""
        if os.environ.get("ANKI_WRITE_LOG"):
            await self._journal("add_tags", await self.invoke(AnkiAction.NOTES_INFO, notes=notes))
        return await self.invoke(AnkiAction.ADD_TAGS, notes=notes, tags=tags)

    async def remove_tags(self, notes: list[int], tags: str) -> None:
        if os.environ.get("ANKI_WRITE_LOG"):
            await self._journal("remove_tags", await self.invoke(AnkiAction.NOTES_INFO, notes=notes))
        return await self.invoke(AnkiAction.REMOVE_TAGS, notes=notes, tags=tags)

    async def suspend(self, cards: list[int]) -> bool:
        return await self.invoke(AnkiAction.SUSPEND, cards=cards)

    async def unsuspend(self, cards: list[int]) -> bool:
        return await self.invoke(AnkiAction.UNSUSPEND, cards=cards)

    async def are_suspended(self, cards: list[int]) -> list[bool | None]:
        return await self.invoke(AnkiAction.ARE_SUSPENDED, cards=cards)

    async def change_deck(self, cards: list[int], deck: str) -> None:
        await self._journal_cards("change_deck", cards)
        return await self.invoke(AnkiAction.CHANGE_DECK, cards=cards, deck=deck)

    async def set_due_date(self, cards: list[int], days: str) -> bool:
        """`days` examples: "1" (1 day from now), "1-7" (random in range), "3!" (reset interval)."""
        await self._journal_cards("set_due_date", cards)
        return await self.invoke(AnkiAction.SET_DUE_DATE, cards=cards, days=days)

    async def forget_cards(self, cards: list[int]) -> None:
        await self._journal_cards("forget_cards", cards)
        return await self.invoke(AnkiAction.FORGET_CARDS, cards=cards)

    async def relearn_cards(self, cards: list[int]) -> None:
        await self._journal_cards("relearn_cards", cards)
        return await self.invoke(AnkiAction.RELEARN_CARDS, cards=cards)

    async def get_reviews_of_cards(self, cards: list[int]) -> dict:
        """Returns {card_id_str: [review_entry_dict, ...]}."""
        return await self.invoke(AnkiAction.GET_REVIEWS_OF_CARDS, cards=cards)

    async def card_reviews(self, deck: str, start_id: int) -> list[list]:
        """Review-log rows [id_ms, card, usn, ease, ivl, last_ivl, factor, time_ms, type]
        for one deck (subdecks included) answered at or after `start_id` (ms)."""
        return await self.invoke(AnkiAction.CARD_REVIEWS, deck=deck, startID=start_id)

    # --- Feature-parity wrappers ---
    async def _multi(
        self, action: AnkiAction, params_list: list[dict]
    ) -> list[tuple[Any, str | None]]:
        """Run one action per params dict in a single `multi` request.

        Returns one (result, error) pair per call, in order. Why: a batch
        action such as `addNotes` fails as a whole, while `multi` keeps each
        call's own outcome, so callers can report per item.
        """
        actions = [
            {"action": action.value, "version": 6, "params": params}
            | ({"key": k} if (k := os.environ.get("ANKI_CONNECT_API_KEY")) else {})
            for params in params_list
        ]
        replies = await self.invoke(AnkiAction.MULTI, actions=actions)
        return [(r.get("result"), r.get("error")) for r in replies]

    async def add_notes_each(
        self, notes: list[dict]
    ) -> list[tuple[int | None, str | None]]:
        """Add notes in one HTTP request, each succeeding or failing alone.

        Returns one (note_id, error) pair per note, in order. `addNotes` is
        avoided because one bad note rejects the whole batch. A
        `canAddNotes...` pre-check is avoided because it ignores pictures.
        """
        return await self._multi(AnkiAction.ADD_NOTE, [{"note": n} for n in notes])

    async def set_card_values(
        self, values: dict[int, dict[str, int]], warning_check: bool = False
    ) -> dict[int, str | None]:
        """Write per-card values (flags, ivl, factor) and return errors by card.

        Values are coerced to int. Why: some AnkiConnect builds accept string
        values, report success, and change nothing. Callers should still
        re-read the cards, because success here is not proof of a change.
        """
        params = [
            {
                "card": cid,
                "keys": list(kv),
                "newValues": [int(v) for v in kv.values()],
                "warning_check": warning_check,
            }
            for cid, kv in values.items()
        ]
        await self._journal_cards("set_card_values", list(values))
        replies = await self._multi(AnkiAction.SET_SPECIFIC_VALUE_OF_CARD, params)
        return {
            cid: _card_value_error(result, error)
            for cid, (result, error) in zip(values, replies, strict=True)
        }

    async def delete_notes(self, notes: list[int]) -> None:
        return await self.invoke(AnkiAction.DELETE_NOTES, notes=notes)

    async def get_tags(self) -> list[str]:
        return await self.invoke(AnkiAction.GET_TAGS)

    async def create_deck(self, deck: str) -> int:
        return await self.invoke(AnkiAction.CREATE_DECK, deck=deck)

    async def sync(self) -> None:
        return await self.invoke(AnkiAction.SYNC)

    async def get_num_cards_reviewed_by_day(self) -> list[list]:
        """Returns [["YYYY-MM-DD", count], ...] for days with reviews."""
        return await self.invoke(AnkiAction.GET_NUM_CARDS_REVIEWED_BY_DAY)

    async def retrieve_media_file(self, filename: str) -> str | bool:
        """Returns base64 content, or False when the file does not exist."""
        return await self.invoke(AnkiAction.RETRIEVE_MEDIA_FILE, filename=filename)

    async def gui_current_card(self) -> dict | None:
        """Card shown in the reviewer; AnkiConnect returns None when not reviewing."""
        return await self.invoke(AnkiAction.GUI_CURRENT_CARD)

    async def gui_selected_notes(self) -> list[int]:
        """Note IDs selected in the Browse window; [] when it is not open."""
        return await self.invoke(AnkiAction.GUI_SELECTED_NOTES)

    async def close(self):
        await self.client.aclose()
