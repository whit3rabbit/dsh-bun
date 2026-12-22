/** Patch files imported with `{ type: 'text' }` so the standalone executable embeds them. */
declare module '*.yml' {
  const content: string
  export default content
}
