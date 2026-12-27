// The separator between two pieces of a line ("Pause · card 6", "Swedish · card 241"): a middle dot with an en space
// (U+2002) on each side. The UI font's plain space is narrow, so " · " read as one run ("Pause.card 6"); the en spaces
// give the dot about the room Listen's counts get from margins.
export const SEP = '\u2002·\u2002';
