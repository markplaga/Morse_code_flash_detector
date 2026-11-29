"""International Morse code table and helpers."""

from __future__ import annotations

MORSE_TABLE: dict[str, str] = {
    "A": ".-", "B": "-...", "C": "-.-.", "D": "-..", "E": ".", "F": "..-.",
    "G": "--.", "H": "....", "I": "..", "J": ".---", "K": "-.-", "L": ".-..",
    "M": "--", "N": "-.", "O": "---", "P": ".--.", "Q": "--.-", "R": ".-.",
    "S": "...", "T": "-", "U": "..-", "V": "...-", "W": ".--", "X": "-..-",
    "Y": "-.--", "Z": "--..",
    "0": "-----", "1": ".----", "2": "..---", "3": "...--", "4": "....-",
    "5": ".....", "6": "-....", "7": "--...", "8": "---..", "9": "----.",
    ".": ".-.-.-", ",": "--..--", "?": "..--..", "'": ".----.", "!": "-.-.--",
    "/": "-..-.", "(": "-.--.", ")": "-.--.-", "&": ".-...", ":": "---...",
    ";": "-.-.-.", "=": "-...-", "+": ".-.-.", "-": "-....-", "_": "..--.-",
    '"': ".-..-.", "$": "...-..-", "@": ".--.-.",
}

REVERSE_TABLE: dict[str, str] = {code: ch for ch, code in MORSE_TABLE.items()}

# Common prosigns that have no single-character equivalent.
PROSIGNS: dict[str, str] = {
    "...---...": "<SOS>",
    "-.-.-": "<CT>",
    "...-.-": "<SK>",
    "........": "<ERR>",
}

UNKNOWN = "\N{REPLACEMENT CHARACTER}"


def decode_symbol(code: str) -> str:
    """Decode a single dot/dash group (e.g. ".-") to its character."""
    if code in REVERSE_TABLE:
        return REVERSE_TABLE[code]
    if code in PROSIGNS:
        return PROSIGNS[code]
    return UNKNOWN


def decode(morse: str) -> str:
    """Decode a Morse string using ' ' between letters and ' / ' between words."""
    words = [w for w in morse.strip().split("/")]
    out = []
    for word in words:
        letters = [decode_symbol(code) for code in word.split() if code]
        if letters:
            out.append("".join(letters))
    return " ".join(out)


def encode(text: str) -> str:
    """Encode text to Morse using ' ' between letters and ' / ' between words."""
    words = []
    for word in text.upper().split():
        codes = [MORSE_TABLE[ch] for ch in word if ch in MORSE_TABLE]
        if codes:
            words.append(" ".join(codes))
    return " / ".join(words)
