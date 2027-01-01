import MiniSearch from "minisearch"

/** Best match first, tolerant of typos and word forms; documents sharing no word with the query are left out. */
export function rankText<T extends { id: string; title: string; body: string }>(docs: T[], query: string): T[] {
  const index = new MiniSearch<T>({
    fields: ["title", "body"],
    searchOptions: { boost: { title: 2 }, prefix: term => term.length > 2, fuzzy: term => (term.length > 3 ? 0.2 : false) },
    processTerm: term => (STOP_WORDS.has(term.toLowerCase()) ? null : term.toLowerCase()),
  })
  index.addAll(docs)
  const byId = new Map(docs.map(doc => [doc.id, doc]))
  return index.search(query).map(hit => byId.get(hit.id as string)!)
}

const STOP_WORDS = new Set("a an and are as at be by for from in is it of on or that the this to with".split(" "))
