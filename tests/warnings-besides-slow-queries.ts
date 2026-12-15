/** The store warns of each slow query, and a loaded machine makes any query slow, so tests counting warnings leave those out. */
export const warningsBesidesSlowQueries = ({ mock }: { mock: { calls: unknown[][] } }) =>
  mock.calls.map(([line]) => String(line)).filter((line) => !line.startsWith("slow store query"));
