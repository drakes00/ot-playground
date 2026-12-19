"""In-memory tag store. See ARCHITECTURE.md section 2.1.

Every value is stored with the bus time of its last write. Each key has one
declared writer; a write by anyone else raises WriterError. The keys
`ecu.<node>.rx.<signal>` are written by the bus layer only.
"""

from config import WRITER_BUS


class WriterError(PermissionError):
    pass


class Store:
    def __init__(self, writers):
        self._writers = dict(writers)
        self._data = {}

    def set(self, key, value, t, writer):
        expected = WRITER_BUS if key.startswith("ecu.") else self._writers.get(key)
        if expected is None:
            raise WriterError(f"{key} has no declared writer")
        if writer != expected:
            raise WriterError(f"{key} is written by {expected}, not {writer}")
        self._data[key] = (value, t)

    def get(self, key, default=None):
        entry = self._data.get(key)
        return default if entry is None else entry[0]

    def age(self, key, now):
        """Bit times since the last write, or None if never written."""
        entry = self._data.get(key)
        return None if entry is None else now - entry[1]

    def snapshot(self):
        return {key: value for key, (value, _) in self._data.items()}
