#!/usr/bin/env python3
"""Builds a sentence deck ordered so that each sentence brings in about one new word.

Reads sentence pairs (target language + English) from .apkg files or a Tatoeba export, deduplicates them, and
orders them greedily:

- A word is "known" once a chosen sentence has contained it. The next sentence is the one with the fewest
  unknown words (ideally exactly one), and among those, the one whose new word is most common, then the shorter
  one. "Common" comes from --freq (Swedish: the OpenSubtitles list from the FrequencyWords project) or, without
  it, from how often the word occurs in the sentence pool itself.
- After each new word, up to --reinforce sentences of only known words follow, chosen to give the most recently
  introduced words more hearings.
- Trimming: each word needs --exposures hearings. A sentence of only known words that would not bring any word
  closer to that is never chosen, so known words don't repeat endlessly.
- Sentences that would bring in more than --max-new words at once are left out.
- Sentences that differ only in names or numbers are duplicates ("Jag är Lin." / "Jag är Maria."): only the first
  is kept.
- Sentences with the same English are one: only the easiest is kept (see one_per_english).
- --min-words-from DECK:N drops that deck's sentences shorter than N words: Swedish_Sentences.apkg is a pattern drill
  whose two-word entries are mostly fragments ("Du med.", "Min fru."), while the other decks' short sentences are
  real ("Skjut inte!", "Hej då.").
- Names and numbers never count as unknown.

Languages (--lang):
- sv: words split on letters; names are words capitalised mid-sentence and never seen in lower case;
  abbreviations written out (see ABBREVIATIONS_SV).
- el: split on letters like Swedish, with the Greek question mark (;) as a sentence end; ranked by the OpenSubtitles
  list for Greek (--freq data/el_50k.txt). Adds a Reading field in Latin letters as Greek is pronounced, with the
  stress marked (Καλημέρα → Kaliméra; see greek_reader), shown by the app but never spoken.
- fi: split on letters like Swedish, but a word is its dictionary form (simplemma), since Finnish inflects so much
  that talo, talon, talossa, taloon would otherwise be four new words. Ranked by the OpenSubtitles list for Finnish
  with each entry's count added to its dictionary form (--freq data/fi_50k.txt). Names stay as written: each
  inflected form of a name (Tomin, Tomille) is its own name.
- ja: adds a Reading field with Hepburn romaji (cutlet), shown by the app but never spoken. No spaces, so words come
  from the fugashi morphological analyzer with the UniDic dictionary, one word per
  base form (住んで and 住む are the same word); names (固有名詞) and numbers (数詞) by part of speech.

The output is text only (Sentence, English): the app reads it with text-to-speech.

Usage: build_deck.py --freq data/sv_50k.txt --out build/smart-swedish.apkg data/*.apkg
       build_deck.py --lang ja --pairs tools/smart-deck/pairs/ja.tsv --limit 10000 --out build/smart-japanese.apkg
       build_deck.py --lang ja --write-pairs data/tatoeba --pairs tools/smart-deck/pairs/ja.tsv   (snapshot only)
"""
import argparse
import collections
import hashlib
import heapq
import html
import json
import os
import re
import sqlite3
import sys
import tempfile
import zipfile

import genanki

# A colon joins too: Finnish and Swedish put endings on abbreviations after one ("TV:tä", "FN:s"), and split
# there the endings were words of their own (n, ta, ssa). An ending on a number ("kello 10:n") goes with it.
WORD = re.compile(r"(?<!\d:)(?<![^\W\d_])[^\W\d_]+(?:[-'’´:][^\W\d_]+)*")
UNRANKED = 1_000_000
# Stands for any name or number in a duplicate key.
NAME = "\x00"

# Abbreviations written out, because text-to-speech reads their period as the end of a sentence and pauses
# ("Mr. Smith kom." → "Mr", pause, "Smith kom"). One table per side, in the words that side's voice should say.
ABBREVIATIONS_SV = {
    "mr": "Mister", "mrs": "Missis", "ms": "Miss", "dr": "Doktor", "mt": "Mount", "st": "Sankt",
    "prof": "Professor", "kl": "klockan", "ca": "cirka", "nr": "nummer", "resp": "respektive",
    "etc": "etcetera", "osv": "och så vidare", "o.s.v": "och så vidare", "dvs": "det vill säga",
    "d.v.s": "det vill säga", "t.ex": "till exempel", "bl.a": "bland annat", "m.m": "med mera",
    "s.k": "så kallad", "f.d": "före detta", "p.g.a": "på grund av", "t.o.m": "till och med",
    "fr.o.m": "från och med",
}
# Greek: Tatoeba's Greek sentences hardly use any ("κ." three times); κ. is read as κύριος, the usual case.
ABBREVIATIONS_EL = {
    "κ": "κύριος", "π.χ": "για παράδειγμα", "κτλ": "και τα λοιπά", "κλπ": "και λοιπά", "δηλ": "δηλαδή",
}
# Finnish: Tatoeba's Finnish sentences use few ("mm." five times).
ABBREVIATIONS_FI = {
    "mm": "muun muassa", "esim": "esimerkiksi", "jne": "ja niin edelleen", "ns": "niin sanottu",
    "yms": "ynnä muuta sellaista", "tms": "tai muuta sellaista", "ym": "ynnä muuta",
}
# Spanish, French, German: the common ones in Tatoeba's sentences. French "M." (Monsieur) is handled on its own in
# expand_abbreviations: matched without regard to case it would also take "10 m." for metres.
ABBREVIATIONS_ES = {
    "sr": "señor", "sra": "señora", "srta": "señorita", "dr": "doctor", "dra": "doctora", "ud": "usted",
    "uds": "ustedes", "etc": "etcétera", "p.ej": "por ejemplo", "aprox": "aproximadamente",
}
ABBREVIATIONS_FR = {
    "dr": "docteur", "etc": "et cetera", "p.ex": "par exemple", "env": "environ",
}
ABBREVIATIONS_DE = {
    "dr": "Doktor", "z.b": "zum Beispiel", "usw": "und so weiter", "bzw": "beziehungsweise", "ca": "circa",
    "d.h": "das heißt", "u.a": "unter anderem", "nr": "Nummer", "evtl": "eventuell", "hr": "Herr",
}
FR_MONSIEUR = re.compile(r"(?<![\w.])M\.(?=\s+[A-ZÀ-Ý])")
# "St." is left out of the English table: Saint or Street, and a wrong guess is worse than a pause.
ABBREVIATIONS_EN = {
    "mr": "Mister", "mrs": "Missus", "ms": "Miz", "dr": "Doctor", "mt": "Mount", "prof": "Professor",
    "e.g": "for example", "i.e": "that is", "etc": "et cetera", "vs": "versus", "approx": "approximately",
}


def abbreviation_pattern(table):
    keys = sorted(table, key=len, reverse=True)
    return re.compile(r"(?<![\w.])(" + "|".join(re.escape(k) for k in keys) + r")\.", re.IGNORECASE)


ABBREVIATION_SV = abbreviation_pattern(ABBREVIATIONS_SV)
ABBREVIATION_EN = abbreviation_pattern(ABBREVIATIONS_EN)
ABBREVIATION_EL = abbreviation_pattern(ABBREVIATIONS_EL)
ABBREVIATION_FI = abbreviation_pattern(ABBREVIATIONS_FI)
ABBREVIATION_ES = abbreviation_pattern(ABBREVIATIONS_ES)
ABBREVIATION_FR = abbreviation_pattern(ABBREVIATIONS_FR)
ABBREVIATION_DE = abbreviation_pattern(ABBREVIATIONS_DE)
# Dotted initialisms ("U.S.A.", "D.C."): without the periods the voice still spells them, without stopping.
INITIALISM = re.compile(r"(?<![\w.])((?:[A-ZÅÄÖΑ-Ω]\.){2,})")
# English titles once written out: never count them as words to learn.
TITLE_WORDS = {"mister", "missis", "miss", "mount"}

# (Swedish field, English field) by lower-cased field names, per note type layout seen in the source decks.
# The 6786-note deck labels its fields the other way round: "sentence" is the English, "translation" the Swedish.
LAYOUTS = [
    ("sentence", "sentence english"),
    ("sentence", "sentence (english)"),
    ("translation", "sentence"),
]


def clean(raw):
    text = re.sub(r"\[sound:[^\]]*\]", " ", raw)
    text = re.sub(r"<br\s*/?>", " ", text, flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    text = html.unescape(text).replace("\xa0", " ")
    return re.sub(r"\s+", " ", text).strip()


def read_pairs(path):
    """Yields (swedish, english) from one .apkg, using the first layout whose fields a note type has."""
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        key = next((k for k in ("collection.anki21", "collection.anki2") if k in names), None)
        if key is None:
            sys.exit(f"{path}: no collection.anki21/anki2 (re-export with 'Support older Anki versions')")
        with tempfile.TemporaryDirectory() as tmp:
            db_path = os.path.join(tmp, "c.db")
            with open(db_path, "wb") as f:
                f.write(z.read(key))
            db = sqlite3.connect(db_path)
            models = json.loads(db.execute("SELECT models FROM col").fetchone()[0])
            columns = {}
            for mid, model in models.items():
                fields = [f["name"].strip().lower() for f in model["flds"]]
                for sv, en in LAYOUTS:
                    if sv in fields and en in fields:
                        columns[int(mid)] = (fields.index(sv), fields.index(en))
                        break
            rows = db.execute("SELECT mid, flds FROM notes ORDER BY id").fetchall()
            db.close()
    for mid, flds in rows:
        if mid not in columns:
            continue
        parts = flds.split("\x1f")
        sv_i, en_i = columns[mid]
        # Some decks list variants in one field ("Du också. <br> Ni också. <br> Dig också."); the English
        # translates the first, and reading all of them in a row sounds like a stammer.
        sv = expand_abbreviations(clean(re.split(r"<br\s*/?>", parts[sv_i], maxsplit=1, flags=re.I)[0]))
        en = expand_abbreviations(clean(parts[en_i]), "en")
        if sv and en:
            yield sv, en


# Tatoeba's per-language exports (downloads.tatoeba.org/exports/per_language/<code>/): <code>_sentences.tsv,
# <code>-eng_links.tsv, and eng/eng_sentences.tsv, all bunzipped into one folder.
TATOEBA_CODES = {"ja": "jpn", "sv": "swe", "el": "ell", "fi": "fin", "es": "spa", "fr": "fra", "de": "deu"}


def tatoeba_raw(folder, lang):
    """Yields (id, sentence, English id, English) as Tatoeba's exports in [folder] have them, for each
    target-language sentence with an English translation, in id order. A sentence with several translations gets
    its first link's."""
    code = TATOEBA_CODES[lang]
    english_for = {}
    with open(os.path.join(folder, f"{code}-eng_links.tsv"), encoding="utf-8") as f:
        for line in f:
            target_id, eng_id = line.rstrip("\n").split("\t")[:2]
            english_for.setdefault(target_id, eng_id)
    wanted = set(english_for.values())
    english = {}
    with open(os.path.join(folder, "eng_sentences.tsv"), encoding="utf-8") as f:
        for line in f:
            sid, _, text = line.rstrip("\n").split("\t", 2)
            if sid in wanted:
                english[sid] = text
    with open(os.path.join(folder, f"{code}_sentences.tsv"), encoding="utf-8") as f:
        rows = [line.rstrip("\n").split("\t", 2) for line in f]
    rows.sort(key=lambda r: int(r[0]))
    for sid, _, text in rows:
        eid = english_for.get(sid, "")
        if eid in english:
            yield sid, text, eid, english[eid]


def clean_pair(lang, target, en):
    """(target, english) tidied for text-to-speech, or None when a side is empty."""
    target = re.sub(r"\s+", " ", target).strip()
    if lang in ("sv", "el", "fi", "es", "fr", "de"):
        target = expand_abbreviations(target, lang)
    en = re.sub(r"\s+", " ", en).strip()
    if target and en:
        return target, expand_abbreviations(en, "en")
    return None


def read_tatoeba(folder, lang):
    """Yields (target, english) straight from Tatoeba's exports in [folder]."""
    for _, text, _, en in tatoeba_raw(folder, lang):
        pair = clean_pair(lang, text, en)
        if pair:
            yield pair


# The snapshot of Tatoeba pairs a deck is built from, committed in pairs/<lang>.tsv: Tatoeba's exports change every
# day, so building straight from them gives a different deck each month and needs 145 MB of downloads.
SNAPSHOT_HEADER = """# {label}–English sentence pairs from Tatoeba (https://tatoeba.org), licensed CC BY 2.0 FR
# (https://creativecommons.org/licenses/by/2.0/fr/). Snapshot of the exports downloaded {date}; refresh with
# tools/smart-deck/build-tatoeba {lang} --refresh. Columns: sentence id, sentence, English id, English, as Tatoeba
# has them (tidying for text-to-speech happens at build time, see clean_pair in build_deck.py).
"""


def write_snapshot(folder, lang, path):
    import datetime

    code = TATOEBA_CODES[lang]
    mtime = os.path.getmtime(os.path.join(folder, f"{code}_sentences.tsv"))
    date = datetime.date.fromtimestamp(mtime).isoformat()
    n = 0
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(SNAPSHOT_HEADER.format(label=LANGUAGES[lang]["label"], date=date, lang=lang))
        for row in tatoeba_raw(folder, lang):
            # A tab or newline inside a sentence would break the columns; Tatoeba's own TSV can't hold one either.
            f.write("\t".join(row) + "\n")
            n += 1
    return n


def read_snapshot(path, lang):
    """Yields (target, english) from a pairs/<lang>.tsv snapshot."""
    with open(path, encoding="utf-8") as f:
        for line in f:
            if line.startswith("#") or not line.strip():
                continue
            _, text, _, en = line.rstrip("\n").split("\t", 3)
            pair = clean_pair(lang, text, en)
            if pair:
                yield pair


def expand_abbreviations(text, lang="sv"):
    table, pattern = {
        "en": (ABBREVIATIONS_EN, ABBREVIATION_EN),
        "el": (ABBREVIATIONS_EL, ABBREVIATION_EL),
        "fi": (ABBREVIATIONS_FI, ABBREVIATION_FI),
        "es": (ABBREVIATIONS_ES, ABBREVIATION_ES),
        "fr": (ABBREVIATIONS_FR, ABBREVIATION_FR),
        "de": (ABBREVIATIONS_DE, ABBREVIATION_DE),
    }.get(lang, (ABBREVIATIONS_SV, ABBREVIATION_SV))
    if lang == "fr":
        text = FR_MONSIEUR.sub("Monsieur", text)

    def write_out(m):
        full = table[m.group(1).lower()]
        # An abbreviation that ended the sentence keeps the period as the sentence's end.
        at_end = not text[m.end():].strip()
        # "Mr.Smith", with no space after the period, still needs one between the words.
        glued = text[m.end() : m.end() + 1].isalnum()
        return full + ("." if at_end else " " if glued else "")
    def join_letters(m):
        at_end = not text[m.end():].strip()
        return m.group(1).replace(".", "") + ("." if at_end else "")

    text = INITIALISM.sub(join_letters, text)
    return pattern.sub(write_out, text)


def tokens(text):
    """[(word, capitalised_mid_sentence)] for the words of [text]; numbers are not words here. A sentence starts at
    the start of the text and after ". ! ? ; : …" anywhere in it, past spaces, quotes and dashes ("Hej. Vad heter
    du?", "Γεια. Πόσοι είστε;"): otherwise the first word of a second sentence counts as a name."""
    out = []
    for m in WORD.finditer(text):
        word = m.group(0)
        # Spanish opens a question or exclamation with ¿ ¡: the word after one still starts the sentence.
        before = text[: m.start()].rstrip(" \t«»“”\"'()—–-¿¡")
        start = not before or before[-1] in ".!?;:…"
        out.append((word.lower(), word[0].isupper() and not start))
    return out


def english_names(pairs, loose=False):
    """Per pair, the words its English has as names: capitalised mid-sentence, or at the start when the English
    sentences write that word as a name elsewhere; a possessive's base too (Tom's → tom). German finds its names
    this way. [loose] also takes a capitalised word the English sentences never write in lower case, though they
    never show it mid-sentence either ("Michael is reading a book." in a pool too small for a second Michael): the
    other languages' rule for a name at a sentence's start, which also asks the target language for no lower case."""
    en_cap, en_lower = collections.Counter(), collections.Counter()
    for _, en in pairs:
        for word, cap in tokens(en):
            if cap:
                en_cap[word] += 1
        for m in WORD.finditer(en):
            if m.group(0).islower():
                en_lower[m.group(0).lower()] += 1
    en_names = {w for w in en_cap if en_cap[w] >= 2 and en_lower[w] * 20 <= en_cap[w]}
    out = []
    for _, en in pairs:
        here = {
            w for m, (w, cap) in zip(WORD.finditer(en), tokens(en))
            if cap or (m.group(0)[0].isupper() and (w in en_names or (loose and not en_lower[w])))
        }
        out.append(here | {w[:-2] for w in here if w.endswith(("'s", "’s"))})
    return out


def analyse_swedish(pairs, questions="?", not_names=frozenset(), names=None):
    """Per pair: {words, content, key}; plus each word's display form and the names found. Also Greek's, through
    analyse_greek: both split on letters and find names by their capitals. [not_names] are words that look like
    names by that rule but are ordinary words."""
    cap_mid, lower = collections.Counter(), collections.Counter()
    tokenised = []
    for sv, _ in pairs:
        toks = tokens(sv)
        tokenised.append(toks)
        for word, cap in toks:
            if cap:
                cap_mid[word] += 1
        for m in WORD.finditer(sv):
            if m.group(0).islower():
                lower[m.group(0).lower()] += 1
    # Names: capitalised mid-sentence, and (nearly) never seen in lower case.
    # A name may be typed in lower case now and then ("μαίρη" once, against 688 "Μαίρη"), so it is capitalised
    # mid-sentence at least 20 times as often as it is seen in lower case, not "never in lower case".
    # [names] given (German, whose nouns all have capitals): that set instead of the rule.
    if names is None:
        names = {w for w in cap_mid if lower[w] * 20 <= cap_mid[w]} - not_names
    names = set(names) | TITLE_WORDS
    en_names = english_names(pairs, loose=True)
    out = []
    for (sv, _), toks, en_here in zip(pairs, tokenised, en_names):
        words = [w for w, _ in toks]
        # Which occurrence is the name goes by its own capital: "Tom" is the name and "tom" (empty) a word, which
        # Swedish writes in lower case 16 times against 6,008 "Tom". A lower-case form seen fewer than 3 times in
        # the whole pool is a typo for the name ("μαίρη" once) and stays a name.
        # A name that only ever starts a sentence ("Bill, avaa ovi.") never shows the mid-sentence capital the rule
        # above needs. It is a name here when the English has it as one ("Bill, answer the door.") and this
        # language (nearly) never writes it in lower case: English capitalises April, Monday and Swedish too, where
        # Swedish, Spanish, French and Finnish don't, and those stay words to learn.
        is_name = [
            (w in names and not (m.group(0).islower() and lower[w] >= 3))
            or (not cap and m.group(0)[0].isupper() and w in en_here and lower[w] < 3 and w not in not_names)
            for (w, cap), m in zip(toks, WORD.finditer(sv))
        ]
        names.update(w for w, n in zip(words, is_name) if n)
        # A question stays apart from the statement ("Var?" where, "Var." was), but "!" is only tone of voice:
        # "Olen!" and "Olen." were the deck's first two cards.
        # Names and numbers go into the key as one placeholder, so "Jag är Lin." and "Jag är Maria." are the same
        # sentence: otherwise a big pool offers one per name, and they make perfect practice sentences.
        template = [NAME if name else w for w, name in zip(words, is_name)]
        # A name of two words is still one name: "Var är Tony?" and "Var är Britney Spears?" are one sentence.
        template = [w for i, w in enumerate(template) if not (w == NAME and i and template[i - 1] == NAME)]
        key = " ".join(template) + (sv.rstrip()[-1:] if sv.rstrip()[-1:] in questions else "")
        out.append({"words": words, "content": {w for w, name in zip(words, is_name) if not name}, "key": key})
    return out, {}, names


# Words Greek writes with a capital that are not names: nationalities, days, months, holidays, in the forms
# Tatoeba's sentences use. Without this list the name rule makes them free words that are never taught. Also
# language names (ουγγρικά), which Greek writes in lower case but some contributors capitalise.
EL_NOT_NAMES = frozenset("""
    δευτέρα δευτέρας δευτέρες τρίτη τρίτης τρίτες τετάρτη τετάρτης τετάρτες πέμπτη πέμπτης πέμπτες
    παρασκευή παρασκευής παρασκευές σάββατο σαββάτου σάββατα σαββάτων σαββάτο κυριακή κυριακής κυριακές
    ιανουάριος ιανουάριο ιανουαρίου γενάρης γενάρη φεβρουάριος φεβρουάριο φεβρουαρίου φλεβάρης φλεβάρη
    μάρτιος μάρτιο μαρτίου μάρτης μάρτη απρίλιος απρίλιο απριλίου απρίλης απρίλη μάιος μάιο μαΐου μάϊο μάης μάη
    ιούνιος ιούνιο ιουνίου ιούλιος ιούλιο ιουλίου αύγουστος αύγουστο αυγούστου
    σεπτέμβριος σεπτέμβριο σεπτεμβρίου σεπτέμβρη οκτώβριος οκτώβριο οκτωβρίου οκτώβρη
    νοέμβριος νοέμβριο νοεμβρίου νοέμβρη δεκέμβριος δεκέμβριο δεκεμβρίου δεκέμβρη
    χριστούγεννα χριστουγέννων πάσχα πάσχας ραμαζάνι
    καναδός καναδή καναδοί καναδές καναδούς καναδό καναδέζος καναδέζα καναδέζοι καναδέζες καναδέζους καναδέζο
    έλληνας έλληνα έλληνες ελλήνων ελληνίδα ελληνίδες
    ιάπωνας ιάπωνα ιάπωνες γιαπωνέζος γιαπωνέζα γιαπωνέζοι γιαπωνέζες γιαπωνέζο
    αμερικανός αμερικανίδα αμερικανοί αμερικάνος αμερικάνο αμερικάνοι αμερικάνων
    γάλλος γάλλο γάλλοι γαλλίδα γερμανός γερμανό γερμανοί γερμανίδα ιταλός ιταλό ιταλοί ιταλίδα
    ισπανός ισπανοί ισπανίδα άγγλος άγγλοι αγγλίδα εγγλέζος εγγλέζα εγγλέζοι ρώσος ρώσο ρώσοι ρωσίδα
    κινέζος κινέζα κινέζοι βρετανός βρετανοί αυστραλός αυστραλή αυστραλοί βραζιλιάνος βραζιλιάνα βραζιλιάνο
    αλγερινός αλγερινή αλγερινοί αραβας άραβας άραβες άραβοι αρμένιος αρμένιοι αρμενίων ουκρανός ουκρανή
    τούρκος τουρκάλα τούρκοι πολωνός πολωνέζα πέρσες ρωμαίος ρωμαίοι κορεάτης κορεάτες βιετναμέζα
    αργεντίνος εβραίος εβραίοι ινδός ινδή ασιάτης ασιάτες ευρωπαίος ευρωπαίοι αφρικανός
    ιταλικά αγγλικά γαλλικά γερμανικά ισπανικά ρωσικά κινέζικα ιαπωνικά γιαπωνέζικα ελληνικά τουρκικά τούρκικα
    βερβέρικα ουγγρικά εβραϊκά περσικά ισλανδικά ουαλικά ιρλανδικά ινδονησιακά λιθουανικά
""".split())


def analyse_greek(pairs):
    analysed, display, names = analyse_swedish(pairs, "?;", EL_NOT_NAMES)
    # A capitalised word shows capitalised in "New words" (Σάββατο, Καναδός); a language name stays lower case.
    display = {w: w[:1].upper() + w[1:] for w in EL_NOT_NAMES if not w.endswith(("ικά", "ικα"))}
    return analysed, display, names


def analyse_spanish(pairs):
    """analyse_swedish's: Spanish writes nouns, days, months and nationalities in lower case, like Swedish."""
    return analyse_swedish(pairs)


# French elision: l'homme, j'ai, c'est, qu'il. The frequency list counts "l'", "j'", "c'" as words of their own, as
# they are heard, so they are split off here; the apostrophe becomes U+02BC while analysing, a letter to the WORD
# pattern, so "l'" stays one token. A word ending so inside another word (aujourd'hui) is left whole, as the list has it.
# Typos Tatoeba has are taken too: a ‘ for the apostrophe, a doubled one (l''air), a space after it (n' y).
FR_ELISION = re.compile(r"(?<![^\W\d_])(qu|jusqu|lorsqu|puisqu|quoiqu|[cdjlmnst])['’‘]{1,2} ?(?=[^\W\d_])", re.IGNORECASE)


# Capitalised in French but ordinary words: Noël (Christmas), Dieu.
FR_NOT_NAMES = frozenset({"noël", "dieu"})


def analyse_french(pairs):
    split = [(FR_ELISION.sub(lambda m: m.group(1) + "\u02bc ", fr), en) for fr, en in pairs]
    analysed, display, names = analyse_swedish(split, not_names=FR_NOT_NAMES)
    for a in analysed:
        a["words"] = [w.replace("\u02bc", "'") for w in a["words"]]
        a["content"] = {w.replace("\u02bc", "'") for w in a["content"]}
    return analysed, display, {n.replace("\u02bc", "'") for n in names}


# Names German Tatoeba gives in German forms (Mary → Maria or Marie, John → Johannes, Alice → Elke, Tom → Thomas),
# so the English of the sentence doesn't have them.
DE_NAMES = frozenset({"maria", "marie", "johannes", "elke", "thomas"})


def analyse_german(pairs):
    """German writes every noun with a capital, so the name rule (capitalised mid-sentence, hardly ever in lower case)
    would make every noun a name, never taught. Here a capitalised German word is a name when the English of the same
    sentence has it as a name too: "Tom ist in Berlin." / "Tom is in Berlin." A noun's English is another word
    ("Der Richter kam." / "The judge came."), and a word that is a name only elsewhere (Mit for MIT, Seine for the
    river) stays a word. In the English, a word counts as a name when capitalised mid-sentence, or at its start if
    the English sentences write it as a name elsewhere. New words show as German writes them (Haus, not haus)."""
    out, names = [], set()
    forms = collections.defaultdict(collections.Counter)
    for (de, _), en_here in zip(pairs, english_names(pairs)):
        en_here = en_here | DE_NAMES
        toks = list(zip(WORD.finditer(de), tokens(de)))
        words = [w for _, (w, _) in toks]
        # German writes a name's possessive without an apostrophe: Toms, Marias.
        is_name = [
            (m.group(0)[0].isupper() and (w in en_here or (w.endswith("s") and w[:-1] in en_here))) or w in TITLE_WORDS
            for m, (w, _) in toks
        ]
        names.update(w for w, n in zip(words, is_name) if n)
        for m, (w, _) in toks:
            before = de[: m.start()].rstrip(" \t«»“”\"'()—–-„")
            if before and before[-1] not in ".!?;:…":
                forms[w][m.group(0)] += 1
        # The duplicate key as analyse_swedish builds it: names as one placeholder, a question kept apart.
        template = [NAME if n else w for w, n in zip(words, is_name)]
        template = [w for i, w in enumerate(template) if not (w == NAME and i and template[i - 1] == NAME)]
        key = " ".join(template) + (de.rstrip()[-1:] if de.rstrip()[-1:] == "?" else "")
        out.append({"words": words, "content": {w for w, n in zip(words, is_name) if not n}, "key": key})
    # Display: the spelling seen most often mid-sentence, where a capital means a noun (or Sie).
    display = {w: c.most_common(1)[0][0] for w, c in forms.items() if c.most_common(1)[0][0] != w}
    return out, display, names


# Greek → Latin letters as pronounced in Modern Greek, for learners who can't read the script yet: η, ι, υ, ει, οι
# are all "i"; αι is "e"; αυ/ευ are "av/ev", or "af/ef" before a voiceless sound; μπ, ντ, γκ are "b, d, g" at the
# start of a word and "mb, nd, ng" inside it; γ before an e or i sound is "y"; δ is "dh" (the "th" of "this"), θ is
# "th" (of "think") and χ "h". The stress accent stays on its vowel (ά → á).
EL_VOWEL = {"α": "a", "ε": "e", "η": "i", "ι": "i", "ο": "o", "υ": "i", "ω": "o"}
EL_CONSONANT = {
    "β": "v", "γ": "g", "δ": "dh", "ζ": "z", "θ": "th", "κ": "k", "λ": "l", "μ": "m", "ν": "n", "ξ": "x", "π": "p",
    "ρ": "r", "σ": "s", "ς": "s", "τ": "t", "φ": "f", "χ": "h", "ψ": "ps",
}
EL_VOICELESS = set("θκξπσςτφχψ")
EL_STRESS = {"a": "á", "e": "é", "i": "í", "o": "ó", "u": "ú"}
EL_WORD = re.compile(r"[\u0370-\u03ff\u1f00-\u1fff]+")


def greek_word(word):
    import unicodedata

    # Letters as (base, stressed, diaeresis): ά is α + stress, ϊ is ι + diaeresis, ΐ both.
    letters = []
    for ch in unicodedata.normalize("NFD", word.lower()):
        if ch == "\u0301":
            letters[-1][1] = True
        elif ch == "\u0308":
            letters[-1][2] = True
        elif letters or ch.strip():
            letters.append([ch, False, False])
    out, i, n = [], 0, len(letters)
    base = lambda k: letters[k][0] if k < n else ""
    plain = lambda k: k < n and not letters[k][2]  # no diaeresis: may join the letter before it

    def front(k):  # an e or i sound starts at k
        return base(k) in ("ε", "η", "ι", "υ") or (base(k) in ("α", "ε", "ο") and base(k + 1) == "ι" and plain(k + 1))

    def vowel(sound, stressed):
        if not stressed:
            return sound
        return sound[:-1] + EL_STRESS[sound[-1]] if sound[-1] in EL_STRESS else sound

    while i < n:
        c, stressed, _ = letters[i]
        nxt = base(i + 1)
        # A digraph's stress is on its second letter; one on the first splits it (τσάι → tsái).
        if c in "αεο" and nxt == "ι" and plain(i + 1) and not stressed:
            out.append(vowel("e" if c == "α" else "i", letters[i + 1][1] or stressed)); i += 2
        elif c == "υ" and nxt == "ι" and plain(i + 1) and not stressed:
            out.append(vowel("i", letters[i + 1][1] or stressed)); i += 2
        elif c == "ο" and nxt == "υ" and plain(i + 1) and not stressed:
            out.append(vowel("ou", letters[i + 1][1] or stressed)); i += 2
        elif c in "αεη" and nxt == "υ" and plain(i + 1) and not stressed:
            after = base(i + 2)
            out.append(vowel(EL_VOWEL[c] if c != "α" else "a", letters[i + 1][1] or stressed))
            out.append("f" if (after == "" or after in EL_VOICELESS) else "v"); i += 2
        elif c in EL_VOWEL:
            out.append(vowel(EL_VOWEL[c], stressed)); i += 1
        elif c == "μ" and nxt == "π":
            out.append("b" if i == 0 else "mb"); i += 2
        elif c == "ν" and nxt == "τ":
            out.append("d" if i == 0 else "nd"); i += 2
        elif c == "γ" and nxt == "κ":
            out.append("g" if i == 0 else "ng"); i += 2
        elif c == "γ" and nxt == "γ":
            out.append("ng"); i += 2
        elif c == "γ" and nxt in ("χ", "ξ"):
            out.append("n"); i += 1
        elif c == "τ" and nxt == "σ":
            out.append("ts"); i += 2
        elif c == "τ" and nxt == "ζ":
            out.append("dz"); i += 2
        elif c == "γ" and front(i + 1):
            out.append("y"); i += 1
            # γι, γυ and γει before another vowel are one sound: για, γεια → ya, γυαλιά → yaliá.
            if base(i) in ("ι", "υ") and plain(i) and not letters[i][1] and base(i + 1) in EL_VOWEL:
                i += 1
            elif base(i) == "ε" and base(i + 1) == "ι" and plain(i + 1) and not (letters[i][1] or letters[i + 1][1]) and base(i + 2) in EL_VOWEL:
                i += 2
        else:
            out.append(EL_CONSONANT.get(c, c)); i += 1
    text = "".join(out)
    if word[:1].isupper():
        text = text[:1].upper() + text[1:]
    return text


def greek_reader():
    """The Reading field for a Greek sentence: each Greek word through greek_word, everything else as it is, with
    the Greek question mark and semicolon as their Latin forms."""
    import unicodedata

    def read(text):
        text = unicodedata.normalize("NFC", text).replace(";", "?").replace("\u00b7", ";")
        return EL_WORD.sub(lambda m: greek_word(m.group(0)), text)

    return read


# simplemma folds the plural pronouns into the singular ones (meidän → minä, heitä → hän); a learner needs me, te
# and he as words of their own.
FI_PRONOUNS = {
    f"{stem}{ending}": base
    for base, stem in (("me", "mei"), ("te", "tei"), ("he", "hei"))
    for ending in ("dän", "dät", "tä", "lle", "llä", "ltä", "stä", "hin", "ssä")
} | {"me": "me", "te": "te", "he": "he"}
# Question words simplemma files under mikä (missä is its "in what"); a learner meets them as words of their own.
FI_OWN_WORDS = {"missä", "mistä", "mihin", "miksi"}


def finnish_lemmatiser():
    import functools

    import simplemma  # only the Finnish build needs it

    @functools.lru_cache(maxsize=None)
    def lemma(word):
        if word in FI_OWN_WORDS:
            return word
        if ":" in word:
            return word.split(":", 1)[0]  # TV:tä, TV:n, TV:ssä: all the abbreviation
        # Some of simplemma's entries end in a period ("paras.", "ne."): drop it.
        return FI_PRONOUNS.get(word) or simplemma.lemmatize(word, lang="fi").lower().rstrip(".") or word

    return lemma


def analyse_finnish(pairs):
    """analyse_swedish's split and names, with each word but a name replaced by its dictionary form. The duplicate
    key keeps the forms as written, so "Menen kotiin." and "Menin kotiin." are both kept."""
    analysed, _, names = analyse_swedish(pairs)
    lemma = finnish_lemmatiser()
    # A name starting a sentence in a form never seen mid-sentence ("Robertista tuli pappi.") isn't in [names],
    # which holds forms as written; but its dictionary form is a name's. Such a capitalised word is a name too,
    # unless that dictionary form is also written in lower case somewhere (tuuli, wind, beside the name Tuuli).
    lower_lemmas = {lemma(m.group(0).lower()) for text, _ in pairs for m in WORD.finditer(text) if m.group(0).islower()}
    name_lemmas = {lemma(n) for n in names} - lower_lemmas
    for (text, _), a in zip(pairs, analysed):
        for w, m in zip(list(a["words"]), WORD.finditer(text)):
            if w in a["content"] and not m.group(0).islower() and lemma(w) in name_lemmas:
                a["content"].discard(w)
        a["words"] = [lemma(w) if w in a["content"] else w for w in a["words"]]
        a["content"] = {lemma(w) for w in a["content"]}
    return analysed, {}, names


def lemma_ranks(path):
    """Finnish ranks: each frequency-list entry's count goes to its dictionary form, so olla ranks by on, oli, olen,
    olisi… together."""
    lemma = finnish_lemmatiser()
    counts = collections.Counter()
    with open(path, encoding="utf-8") as f:
        for line in f:
            word, _, count = line.strip().partition(" ")
            if word and count.isdigit():
                counts[lemma(word.lower())] += int(count)
    return {w: i for i, (w, _) in enumerate(counts.most_common())}


JA_SKIP = {"補助記号", "空白", "記号"}  # punctuation, spaces, symbols: not words


def analyse_japanese(pairs):
    """Per pair: {words, content, key}; plus each word's display form and the names found. A word is its UniDic
    lemma (one per base form, so 住んで and 住む match), shown as its written base form (住む, する)."""
    import fugashi  # only the Japanese build needs it

    tagger = fugashi.Tagger()
    display, names, out = {}, set(), []
    for ja, _ in pairs:
        words, content, surfaces = [], set(), []
        for t in tagger(ja):
            f = t.feature
            if f.pos1 in JA_SKIP:
                continue
            # Names and numbers as one placeholder: see analyse_swedish.
            surfaces.append(NAME if f.pos2 in ("固有名詞", "数詞") else t.surface)
            # Lemmas carry a disambiguator after a hyphen ("私-代名詞", "トム-Thom").
            lemma = (f.lemma or t.surface).split("-", 1)[0] or t.surface
            words.append(lemma)
            display.setdefault(lemma, f.orthBase or t.surface)
            if f.pos2 in ("固有名詞", "数詞"):
                names.add(lemma)
            else:
                content.add(lemma)
        end = ja.rstrip()[-1:]
        surfaces = [w for i, w in enumerate(surfaces) if not (w == NAME and i and surfaces[i - 1] == NAME)]
        out.append({"words": words, "content": content, "key": " ".join(surfaces) + (end if end in "?？" else "")})
    return out, display, names


def japanese_reader():
    """Hepburn romaji for a sentence, as it is pronounced: particles as said (は → wa) and loanwords as the
    voice reads them (ロンドン → Rondon, not London). Readings are the analyzer's guesses from context."""
    import cutlet  # only the Japanese build needs it

    katsu = cutlet.Cutlet()
    katsu.use_foreign_spelling = False
    # cutlet writes the dot between a foreign name's parts (エドガー・ドガ) as "/".
    return lambda text: re.sub(r"\s*/\s*", " ", katsu.romaji(text))


def pool_ranks(analysed):
    """Ranks by how often each word occurs in the sentence pool: for a language without an outside list."""
    counts = collections.Counter(w for a in analysed for w in a["content"])
    # Ties broken by the word itself: most_common() keeps them in the order they were counted, which comes from
    # iterating sets of words, and Python orders those differently in every run, so the deck came out different
    # each time.
    return {w: i for i, (w, _) in enumerate(sorted(counts.items(), key=lambda wc: (-wc[1], wc[0])))}


def load_ranks(path):
    ranks = {}
    with open(path, encoding="utf-8") as f:
        for i, line in enumerate(f):
            word = line.split(" ", 1)[0].strip().lower()
            if word and word not in ranks:
                ranks[word] = i
    return ranks


def load_senses(lang):
    """{word: [(tagged word, required clue regex, forbidden clue regex or None)]} from senses/<lang>.tsv, or {} if
    the language has none. The tagged word is "headword (label)", the headword being the optional fourth column or
    else the word itself; a label of "=" makes it the plain headword (a lemmatiser's wrong guess corrected). See the
    header of senses/sv.tsv for the format."""
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "senses", f"{lang}.tsv")
    if not os.path.exists(path):
        return {}

    def pattern(clues):
        if not clues:
            return None
        alts = [re.escape(c[:-1]) + r"\w*" if c.endswith("*") else re.escape(c) + r"\b" for c in clues]
        return re.compile(r"\b(?:" + "|".join(alts) + ")", re.IGNORECASE)

    senses = collections.defaultdict(list)
    with open(path, encoding="utf-8") as f:
        for line in f:
            if not line.strip() or line.startswith("#"):
                continue
            word, label, clues, *rest = line.rstrip("\n").split("\t")
            headword = rest[0].strip() if rest and rest[0].strip() else word
            tagged = headword if label == "=" else f"{headword} ({label})"
            clues = [c.strip() for c in clues.split("|") if c.strip()]
            senses[word].append((tagged, pattern([c for c in clues if not c.startswith("!")]),
                                 pattern([c[1:] for c in clues if c.startswith("!")])))
    return dict(senses)


def apply_senses(pairs, analysed, senses):
    """Gives a sentence "word (label)" in place of the plain word when its English shows that less common meaning
    (load_senses). Returns how many sentences each meaning got, for the report and for ranking."""
    got = collections.Counter()
    for (_, en), a in zip(pairs, analysed):
        for word in a["content"] & senses.keys():
            if a["words"].count(word) > 1:
                continue  # "Var var du?": which one the English means is anyone's guess
            matched = [tagged for tagged, want, unless in senses[word]
                       if want.search(en) and not (unless and unless.search(en))]
            if len(matched) != 1:
                continue
            tagged = matched[0]
            a["words"] = [tagged if w == word else w for w in a["words"]]
            a["content"] = (a["content"] - {word}) | {tagged}
            got[tagged] += 1
    return got


def rank_senses(ranks, analysed, got):
    """A less common meaning ranks behind its word by how much rarer it is in the pool: about Zipf's law, where a
    word's rank grows as its frequency falls. "gift (poison)" in 5 sentences against "gift" in 50 ranks 10 times
    further down."""
    plain = collections.Counter(w for a in analysed for w in a["content"])
    for tagged, n in got.items():
        if not tagged.endswith(")"):
            continue  # a corrected lemma: an ordinary word with its own rank
        word = tagged.rsplit(" (", 1)[0]
        # A German headword is capitalised (Morgen) where the ranks and the plain word are lower case (morgen):
        # looked up as written, every German noun meaning ranked last and was never taught.
        if word not in ranks and word not in plain:
            word = word.lower()
        base = ranks.get(word, UNRANKED)
        ranks[tagged] = base if base == UNRANKED else int(base * max(1.0, plain[word] / n))


# One word in quotes: « », " ", “ ”, „ “, ' ' or ’.
QUOTED_WORD = re.compile(r"[«\"“”„‘’']\s*([^\W\d_][\w'’-]+)\s*[»\"“”‘’']")


def quotes_a_foreign_word(target, en, words, content):
    """True when the sentence quotes a single word that is a name to the analysis and the English quotes the very
    same word: a sentence about a foreign word (Kan du inte skriva "Pfirsichbäumchen"?, « Okonatta », είναι η
    κατάλληλη λέξη.), which the voice reads as gibberish. A quoted name the English doesn't quote ("City" hat gegen
    "United" verloren.) or quotes differently stays."""
    names = {w for w in words if w not in content}
    en_quoted = {m.group(1).lower() for m in QUOTED_WORD.finditer(en)}
    return any((w := m.group(1).lower()) in names and w in en_quoted for m in QUOTED_WORD.finditer(target))


def one_per_english(sentences, ranks):
    """Keeps one sentence per English translation, and returns (kept, how many were dropped).

    Tatoeba often has several translations of one English sentence ("Det där är en av mina." / "Den där är en av
    mina.", "Jag behöver dig." / "Jag behöver er."). Heard without the screen they are one English line and two
    target sentences a word apart, with nothing to say why, and the reinforcement step put the twin straight after
    the first, since it repeats every recent word. The one kept is the easiest: its rarest word the most common,
    then the fewest words, then the first in the pool. The others keep their places relative to each other."""
    best = {}
    for i, s in enumerate(sentences):
        key = " ".join(s["en"].casefold().split())
        score = (max((ranks.get(w, UNRANKED) for w in s["words"]), default=0), s["length"], i)
        if key not in best or score < best[key][0]:
            best[key] = (score, i)
    keep = sorted(i for _, i in best.values())
    return [sentences[i] for i in keep], len(sentences) - len(keep)


def build_order(sentences, ranks, exposures_target, reinforce, max_new, recent_window=20, spacing=None):
    """Returns [(index, new_words)] in teaching order. [sentences] items: dict with 'words' (set), 'length' and
    'names' (how many of its words are names or numbers).

    [spacing]: gaps in cards between a word's hearings (each counted from the hearing before), e.g. [2, 8, 20, 70,
    200] for hearings 2, 10, 30, 100 and 300 cards after the first. With it, a word's further hearings come when
    they are due, most overdue first, instead of the newest word getting the next few sentences; and a word needs
    len(spacing) + 1 hearings in all."""
    if spacing:
        exposures_target = len(spacing) + 1
    n = len(sentences)
    by_word = collections.defaultdict(list)
    for i, s in enumerate(sentences):
        for w in s["words"]:
            by_word[w].append(i)

    known = set()
    heard = collections.Counter()
    unknown = [set(s["words"]) for s in sentences]
    chosen = [False] * n
    introduced = []  # words in the order they became known

    def new_key(i):
        u = unknown[i]
        # Names break ties before length: otherwise swapping one city for another makes endless "new" sentences.
        return (len(u), max(ranks.get(w, UNRANKED) for w in u), sentences[i]["names"], sentences[i]["length"], i)

    heap = [new_key(i) for i in range(n) if unknown[i]]
    heapq.heapify(heap)

    def pop_new():
        while heap:
            key = heapq.heappop(heap)
            i = key[-1]
            if chosen[i] or not unknown[i] or key != new_key(i):
                continue  # stale entry
            if key[0] > max_new:
                # The heap is ordered by the unknown count, so nothing left is within the limit now; it stays
                # queued in case later sentences teach enough of its words.
                heapq.heappush(heap, key)
                return None
            return i
        return None

    def deficit(i):
        return sum(max(0, exposures_target - heard[w]) for w in sentences[i]["words"])

    def pick_reinforcement():
        for w in reversed(introduced[-recent_window:]):
            if heard[w] >= exposures_target:
                continue
            best = None
            for i in by_word[w]:
                if chosen[i] or unknown[i]:
                    continue
                key = (deficit(i), -sentences[i]["names"], -sentences[i]["length"])
                if best is None or key > best[0]:
                    best = (key, i)
            if best:
                return best[1]
        return None

    due = {}  # word -> (stage, card position its next hearing is due at), spacing only; stage = hearings - 1
    stages = [[] for _ in spacing or []]  # one heap per stage: within a stage every gap is the same length
    last = {}  # word -> the card position it was last heard at

    def schedule(w, pos):
        k = heard[w] - 1
        if k < len(spacing):
            due[w] = (k, pos + spacing[k])
            heapq.heappush(stages[k], (pos + spacing[k], w))
        else:
            due.pop(w, None)

    def top(k):
        heap = stages[k]
        while heap and due.get(heap[0][1]) != (k, heap[0][0]):
            heapq.heappop(heap)  # stale
        return heap[0] if heap else None

    def pick_spaced(pos, only_due=True, look=300):
        """A sentence of known words for the word most overdue relative to its gap (2 cards late on a 2-card gap
        outranks 20 cards late on a 200-card gap), so a new word's quick repeat isn't starved by a backlog of old
        ones; among its sentences, the one covering the most other due words. With only_due False (nothing is due,
        but the pace calls for a review card), the word closest to due, skipping any heard in the last few cards.
        A word with no sentence of known words yet is tried again RETRY cards later, so it never blocks the queue."""
        RETRY, MIN_GAP = 25, 3
        skipped = []
        result = None
        for _ in range(look):
            best_stage, best_score = None, None
            for k in range(len(stages)):
                t = top(k)
                if t is None:
                    continue
                score = (pos - t[0]) / spacing[k]
                if k == 0 and score >= 0:
                    score = float("inf")  # the quick repeat, which catches the new word's meaning, goes first
                if best_score is None or score > best_score:
                    best_stage, best_score = k, score
            if best_stage is None or (only_due and best_score < 0):
                break
            d, w = heapq.heappop(stages[best_stage])
            if not only_due and pos - last.get(w, -MIN_GAP) < MIN_GAP:
                skipped.append((best_stage, d, w))
                continue
            best = None
            for i in by_word[w]:
                if chosen[i] or unknown[i]:
                    continue
                covered = sum(1 for x in sentences[i]["words"] if x in due and due[x][1] <= pos)
                key = (covered, -sentences[i]["names"], -sentences[i]["length"])
                if best is None or key > best[0]:
                    best = (key, i)
            if best:
                skipped.append((best_stage, d, w))
                result = best[1]
                break
            due[w] = (best_stage, max(d, pos) + RETRY)
            heapq.heappush(stages[best_stage], (due[w][1], w))
        for k, d, w in skipped:
            heapq.heappush(stages[k], (d, w))
        return result

    if spacing:
        # Keeps today's pace (reinforce review cards per new word): what is due first, else what is due soonest.
        pick_reinforcement = lambda: pick_spaced(len(order)) or pick_spaced(len(order), only_due=False)  # noqa: E731
        fallback = lambda: pick_spaced(len(order), only_due=False)  # noqa: E731
    else:
        fallback = pick_reinforcement

    order = []
    run = 0
    while True:
        pick = pick_reinforcement() if run < reinforce else None
        if pick is not None:
            run += 1
        else:
            pick = pop_new()
            if pick is not None:
                run = 0
            else:
                pick = fallback()
                if pick is None:
                    break
        chosen[pick] = True
        new_words = sorted(unknown[pick], key=lambda w: (ranks.get(w, UNRANKED), w))
        order.append((pick, new_words))
        for w in sentences[pick]["words"]:
            heard[w] += 1
            if spacing:
                last[w] = len(order) - 1
                schedule(w, len(order) - 1)
        for w in new_words:
            known.add(w)
            introduced.append(w)
            for j in by_word[w]:
                if j != pick and w in unknown[j]:
                    unknown[j].discard(w)
                    if unknown[j] and not chosen[j]:
                        heapq.heappush(heap, new_key(j))
        unknown[pick] = set()
    return order


# Any fixed moment works (2026-11-13, the first smart deck); what matters is that it never changes.
BUILD_TIMESTAMP = 1_763_020_800

# Sentences with digits are left out ("Sie ist 81." looks like three easy words, but the voice says
# "einundachtzig", a word never taught). Numbers written out as words are taught like any other word.
LANGUAGES = {
    "sv": {"analyse": analyse_swedish, "max_words": 14, "label": "Swedish"},
    "ja": {"analyse": analyse_japanese, "max_words": 20, "label": "Japanese", "reader": japanese_reader},
    "el": {"analyse": analyse_greek, "max_words": 14, "label": "Greek", "reader": greek_reader},
    "fi": {"analyse": analyse_finnish, "max_words": 12, "label": "Finnish", "ranks": lemma_ranks},
    "es": {"analyse": analyse_spanish, "max_words": 14, "label": "Spanish"},
    "fr": {"analyse": analyse_french, "max_words": 14, "label": "French"},
    "de": {"analyse": analyse_german, "max_words": 14, "label": "German"},
}


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("decks", nargs="*", help="source .apkg files (Swedish sentence decks)")
    ap.add_argument("--lang", choices=sorted(LANGUAGES), default="sv", help="the target language (default sv)")
    ap.add_argument("--pairs", metavar="FILE", help="also read pairs from a Tatoeba snapshot (pairs/<lang>.tsv)")
    ap.add_argument("--write-pairs", metavar="DIR", help="write the --pairs snapshot from Tatoeba's exports in DIR, and stop")
    ap.add_argument("--freq", help="frequency list, one 'word count' per line, most common first; "
                                   "without it, words are ranked by how often they occur in the pool")
    ap.add_argument("--out", help="output .apkg (required unless --write-pairs)")
    ap.add_argument("--report", help="also write the order as TSV here")
    ap.add_argument("--limit", type=int, help="stop after this many sentences")
    ap.add_argument("--exposures", type=int, default=5, help="hearings each word should get (default 5)")
    ap.add_argument("--reinforce", type=int, default=2, help="known-word sentences allowed after each new word (default 2)")
    ap.add_argument("--spacing", help="gaps in cards between a word's hearings, e.g. 2,8,20,70,200 (replaces --exposures)")
    ap.add_argument("--max-new", type=int, default=3, help="leave out sentences bringing in more new words (default 3)")
    ap.add_argument("--max-words", type=int, help="drop sentences longer than this (default: 14 sv and el, 12 fi, 20 ja)")
    ap.add_argument("--min-words-from", action="append", default=[], metavar="DECK:N",
                    help="drop sentences shorter than N words from the .apkg named DECK (repeatable)")
    ap.add_argument("--name", help="deck name (default: '<Language> sentences: one new word at a time')")
    args = ap.parse_args()
    language = LANGUAGES[args.lang]
    max_words = args.max_words or language["max_words"]
    name = args.name or f"{language['label']} sentences: one new word at a time"
    if args.write_pairs:
        if not args.pairs:
            ap.error("--write-pairs needs --pairs FILE to write")
        n = write_snapshot(args.write_pairs, args.lang, args.pairs)
        print(f"wrote {n} pairs to {args.pairs}")
        return
    if not args.out:
        ap.error("--out is required")
    if not args.decks and not args.pairs:
        ap.error("give .apkg files, --pairs FILE, or both")

    min_words = {}
    for item in args.min_words_from:
        deck_name, _, n = item.rpartition(":")
        min_words[deck_name] = int(n)

    pairs, per_source, fragments = [], {}, 0
    for path in args.decks:
        got = list(read_pairs(path))
        floor = min_words.get(os.path.basename(path), 0)
        if floor:
            kept = [(t, en) for t, en in got if len(WORD.findall(t)) >= floor]
            fragments += len(got) - len(kept)
            got = kept
        per_source[os.path.basename(path)] = len(got)
        pairs.extend(got)
    if args.pairs:
        got = list(read_snapshot(args.pairs, args.lang))
        per_source["Tatoeba"] = len(got)
        pairs.extend(got)

    analysed, display, names = language["analyse"](pairs)
    senses = load_senses(args.lang)
    sense_counts = apply_senses(pairs, analysed, senses) if senses else collections.Counter()
    ranks = language.get("ranks", load_ranks)(args.freq) if args.freq else pool_ranks(analysed)
    rank_senses(ranks, analysed, sense_counts)

    seen, sentences = set(), []
    duplicates = too_long = no_words = digits = foreign = 0
    for (target, en), a in zip(pairs, analysed):
        if a["key"] in seen:
            duplicates += 1
            continue
        seen.add(a["key"])
        if len(a["words"]) > max_words:
            too_long += 1
            continue
        if not a["content"]:
            no_words += 1
            continue
        if re.search(r"\d", target):
            digits += 1
            continue
        if quotes_a_foreign_word(target, en, a["words"], a["content"]):
            foreign += 1
            continue
        names_in = sum(1 for w in a["words"] if w not in a["content"])
        sentences.append({"text": target, "en": en, "words": a["content"], "length": len(a["words"]), "names": names_in})
    sentences, same_english = one_per_english(sentences, ranks)

    spacing = [int(n) for n in args.spacing.split(",")] if args.spacing else None
    order = build_order(sentences, ranks, args.exposures, args.reinforce, args.max_new, spacing=spacing)
    trimmed = len(sentences) - len(order)
    if args.limit:
        order = order[: args.limit]

    def shown(words):
        return ", ".join(display.get(w, w) for w in words)

    # A language with a romanization (Japanese) adds a Reading field, shown but never spoken. It is its own card
    # type: Anki would refuse an import that changed the fields of an existing one.
    reader = language.get("reader", lambda: None)()
    if reader:
        model = genanki.Model(
            1_731_492_011,
            "Language Listen: one new word at a time, with reading",
            fields=[{"name": "Sentence"}, {"name": "Reading"}, {"name": "English"}, {"name": "New words"},
                    {"name": "Language Code"}],
            templates=[{
                "name": "Listen",
                "qfmt": '{{Sentence}}<br><small>{{Reading}}</small>',
                "afmt": '{{FrontSide}}<hr id="answer">{{English}}<br><small>{{New words}}</small>',
            }],
        )
    else:
        model = genanki.Model(
            1_731_492_001,
            "Language Listen: one new word at a time",
            fields=[{"name": "Sentence"}, {"name": "English"}, {"name": "New words"}, {"name": "Language Code"}],
            templates=[{
                "name": "Listen",
                "qfmt": "{{Sentence}}",
                "afmt": '{{FrontSide}}<hr id="answer">{{English}}<br><small>{{New words}}</small>',
            }],
        )
    # The first Swedish deck keeps the id it was first published with; every other deck gets one from its name,
    # so two decks never share an id (Anki would merge them on import).
    first_swedish = args.lang == "sv" and not args.name and not args.pairs
    deck_id = 1_731_492_002 if first_swedish else int(hashlib.sha1(name.encode()).hexdigest()[:8], 16)
    deck = genanki.Deck(deck_id, name)
    for i, new_words in order:
        s = sentences[i]
        deck.add_note(genanki.Note(
            model=model,
            fields=(
                [html.escape(s["text"]), html.escape(reader(s["text"])), html.escape(s["en"]), html.escape(shown(new_words)), args.lang]
                if reader
                else [html.escape(s["text"]), html.escape(s["en"]), html.escape(shown(new_words)), args.lang]
            ),
            guid=genanki.guid_for(s["text"]),
        ))
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    # A fixed timestamp: genanki otherwise derives every note and card id from the clock, so two builds of the same
    # deck would differ, and the catalogue (scripts/build-packs) would offer an unchanged deck as an update.
    genanki.Package(deck).write_to_file(args.out, timestamp=BUILD_TIMESTAMP)

    if args.report:
        with open(args.report, "w", encoding="utf-8") as f:
            f.write(f"#\tnew words\t{language['label']}\tEnglish\n")
            for n, (i, new_words) in enumerate(order, 1):
                f.write(f"{n}\t{shown(new_words)}\t{sentences[i]['text']}\t{sentences[i]['en']}\n")

    per_sentence = collections.Counter(min(len(nw), 4) for _, nw in order)
    vocab = sum(len(nw) for _, nw in order)
    print(f"read: {sum(per_source.values())} pairs " + ", ".join(f"{k}: {v}" for k, v in per_source.items()))
    print(f"removed: {fragments} fragments (--min-words-from), {duplicates} duplicates (same but for names/numbers), {too_long} longer than {max_words} words, {no_words} only names/numbers, {digits} with digits, {foreign} about a quoted foreign word, {same_english} with the same English as another")
    print(f"names (never unknown): {len(names)}, e.g. {', '.join(sorted(names)[:8])}")
    print(f"ordered {len(order) + (0 if not args.limit else 0)} of {len(sentences)} sentences; {trimmed} trimmed (repetition, or over {args.max_new} new words)"
          + (f"; cut at --limit {args.limit}" if args.limit else ""))
    print(f"words taught: {vocab}")
    if sense_counts:
        print("meanings told apart: " + ", ".join(f"{w}: {n}" for w, n in sense_counts.most_common()))
    print("new words per sentence: " + ", ".join(f"{'4+' if k == 4 else k}: {per_sentence[k]}" for k in sorted(per_sentence)))
    print(f"wrote {args.out}")


if __name__ == "__main__":
    main()
