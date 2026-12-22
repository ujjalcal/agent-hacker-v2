/** Key an article link is matched to an item by. */
export function cleanLink(u: string): string {
  return u
    .replace(/arxiv\.org\/(?:html|pdf)\//g, "arxiv.org/abs/")
    .replace(/(arxiv\.org\/abs\/[\w.]+)v\d+$/, "$1");
}
