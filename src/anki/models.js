export function createCard({ id, front, back, frontAudio, backAudio }) {
  return {
    id,
    front,
    back,
    frontAudio: frontAudio ?? [],
    backAudio: backAudio ?? [],
  };
}

export function createDeck({ name, cards }) {
  return { name, cards };
}
