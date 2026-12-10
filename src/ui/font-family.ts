/** Quote one local font family for the interface font stack. */
export function cssFontFamily(name: string): string {
  return '"' + name.replace(/["\\<\x00-\x1f\x7f]/g, (character) => "\\" + character.charCodeAt(0).toString(16) + " ") + '"';
}
