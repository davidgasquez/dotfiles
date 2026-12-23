// A short, repeatable label without exposing a conversation title on screen.
// This is cosmetic: connections are scoped by the full session ID, not the name.
const colors = ["Amber", "Jade", "Snow", "Night", "Coral", "Ruby", "Silver", "Gold",
  "Copper", "Cloud", "Moss", "Indigo", "Ember", "Violet", "Mint", "Blue"];
const animals = ["Fox", "Lynx", "Otter", "Panda", "Hare", "Raven", "Moth", "Gecko",
  "Owl", "Badger", "Finch", "Orca", "Koala", "Crane", "Seal", "Tiger"];

export function groupName(session: string) {
  const byte = Number.parseInt(session.slice(-2), 16);
  return `${colors[byte >> 4]} ${animals[byte & 15]}`;
}
