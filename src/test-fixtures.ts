/** Join throwaway pieces so test source never stores a whole credential. */
export function parts(...chunks: string[]): string {
  return chunks.join("");
}
