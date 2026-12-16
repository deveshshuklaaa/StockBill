"""StockBill product mark for generated PDFs and Excel files.

Purely additive: if the PNG is missing, exports carry no mark and never fail.
"""

import logging
from functools import lru_cache
from pathlib import Path

logger = logging.getLogger(__name__)

STOCKBILL_MARK_PATH = Path(__file__).resolve().parent / "assets" / "stockbill-icon-192.png"


@lru_cache(maxsize=1)
def _read_mark(path):
    try:
        return Path(path).read_bytes()
    except OSError:
        logger.warning("StockBill brand mark not found at %s; exports will not carry it.", path)
        return None


def stockbill_mark_png():
    """PNG bytes of the StockBill mark, or None if the file is unavailable."""
    return _read_mark(STOCKBILL_MARK_PATH)
