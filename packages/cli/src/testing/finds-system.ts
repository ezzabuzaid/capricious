// The source of a system that finds this one document for every query.
export const findsSystem = (
  document: string,
) => `export default async function finds() {
  return {
    unavailable: [],
    retrieve: async () => ({
      passages: [{ passage: { id: '${document}', source: '${document}', content: '' } }],
      failures: new Map(),
    }),
  };
}
`;
