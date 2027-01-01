/**
 * Generated TypeScript types as trees, and the choice of which repeated ones the SDK declares once.
 * A tree holds no indentation of its own, so equal types match at any depth.
 * @module @deepseek-ai/dsh-tool-registry-ptc/src/type-document
 */

/** A composable type that can be flattened without recursive string concatenation. */
export interface TypeDocument {
  /**
   * `object` indents its members one level, `array` holds its item type as the only part, and `inline` joins its parts.
   * In text parts, a newline can only be the first character.
   */
  readonly layout: 'inline' | 'object' | 'array'
  readonly parts: readonly (string | TypeDocument)[]
  /** Property name of each nested type of an `object`, in order. */
  readonly keys?: readonly string[]
  /** Whether the text holds `|` or `&` anywhere, which puts an array item in parentheses. */
  readonly containsUnionOrIntersection: boolean
}

/**
 * Build one type from its parts.
 * @param layout - How the parts are joined.
 * @param parts - Text and nested types in output order.
 * @param keys - Property name of each nested type of an `object`.
 * @returns the type.
 */
export function typeDocument(
  layout: TypeDocument['layout'], parts: readonly (string | TypeDocument)[], keys?: readonly string[],
): TypeDocument {
  return {
    layout,
    parts,
    ...keys === undefined ? {} : { keys },
    containsUnionOrIntersection: parts.some(part => typeof part === 'string'
      ? part.includes('|') || part.includes('&')
      : part.containsUnionOrIntersection),
  }
}

/** Two spaces per level. */
function pad(indent: number): string {
  return '  '.repeat(indent)
}

/** Names of the types that are declared once. */
export type TypeNames = (document: TypeDocument) => string | undefined

/**
 * Write one type as text, with an explicit work stack.
 * @param document - Type to write out, even when it has a name itself.
 * @param indent - Indentation level of the line that the type starts on.
 * @param nameOf - Names that replace nested types.
 * @returns the TypeScript text.
 */
export function flattenTypeDocument(document: TypeDocument, indent = 0, nameOf: TypeNames = () => undefined): string {
  const chunks: string[] = []
  const tasks: { part: string | TypeDocument; indent: number }[] = [{ part: document, indent }]
  for (let task = tasks.pop(); task !== undefined; task = tasks.pop()) {
    const { part } = task
    const depth = task.indent
    if (typeof part === 'string') {
      chunks.push(part.startsWith('\n') ? `\n${pad(depth)}${part.slice(1)}` : part)
      continue
    }
    const nested = part.layout === 'object' ? depth + 1 : depth
    const named = part.parts.map(child => typeof child === 'string' ? child : nameOf(child) ?? child)
    const parenthesize = part.layout === 'array' && part.containsUnionOrIntersection && named.every(child => typeof child !== 'string')
    const parts = part.layout !== 'array' ? named : parenthesize ? ['(', ...named, ')[]'] : [...named, '[]']
    for (const child of parts.toReversed()) tasks.push({ part: child, indent: typeof child === 'string' ? depth : nested })
  }
  return chunks.join('')
}

/** One type that a tool's declaration starts with. */
export interface TypeRoot {
  readonly tool: string
  /** Name for the type when no property holds it. */
  readonly label: string
  readonly document: TypeDocument
}

/** The declarations that replace repeated types. */
export interface SharedTypes {
  /** Name to write instead of a type, or `undefined` to write the type out. */
  readonly nameOf: TypeNames
  /** Declarations by the first tool that uses them, each after those it refers to. */
  readonly declarations: ReadonlyMap<string, readonly string[]>
}

/** A name for a short type makes a reader look it up and saves next to nothing, so sharing must save this much text. */
const MIN_SAVED_CHARACTERS = 200

/** Names that the SDK text already uses. */
const RESERVED_NAMES = ['JsonValue', 'Image', 'ToolCallError', 'Error', 'Promise', 'Record']

/** Join the ASCII letters and digits of a tool or property name; nothing else of it may enter the SDK as code. */
function pascalCase(name: string): string {
  return name.split(/[^A-Za-z0-9]+/).map(word => word.slice(0, 1).toUpperCase() + word.slice(1)).join('')
}

/** One place where a type is written. */
interface Occurrence {
  readonly document: TypeDocument
  readonly tool: string
  readonly label: string
}

/** All equal occurrences of one type. */
interface DistinctType {
  readonly id: number
  first: Occurrence
  /** Places that hold this type when each type around it is written once. */
  uses: number
  /** Length of its text, with names for the shared types inside it. */
  length: number
  name?: string
}

/** The first property that allows one string only, such as `kind: "weekly"`, which tells the types of a union apart. */
function discriminant(type: TypeDocument): string | undefined {
  if (type.layout !== 'object') return undefined
  const texts = type.parts.flatMap(part => typeof part === 'string' ? [] : part.parts)
  return texts.find(text => typeof text === 'string' && /^"[^"\\]*"$/.test(text)) as string | undefined
}

/** List every type of every root, each before the types inside it. */
function listOccurrences(roots: readonly TypeRoot[]): Occurrence[] {
  const occurrences: Occurrence[] = []
  for (const root of roots) {
    const tasks: Occurrence[] = [root]
    for (let task = tasks.pop(); task !== undefined; task = tasks.pop()) {
      const { document: { parts, keys }, tool, label } = task
      occurrences.push(task)
      const nested = parts.filter(part => typeof part !== 'string')
        .map((document, index) => ({ document, tool, label: keys?.[index] ?? `${label} ${discriminant(document) ?? ''}` }))
      for (const occurrence of nested.toReversed()) tasks.push(occurrence)
    }
  }
  return occurrences
}

/** Add a number to a name that is taken. */
function uniqueName(name: string, taken: ReadonlySet<string>): string {
  let unique = name
  for (let suffix = 2; taken.has(unique); suffix++) unique = `${name}${suffix}`
  return unique
}

/**
 * Choose names for the types that occur more than once, so that the SDK can declare each of them once.
 * @param roots - Types of all tools in the order the SDK lists them.
 * @returns names and declarations, which depend only on `roots`.
 */
export function shareTypes(roots: readonly TypeRoot[]): SharedTypes {
  const types = new Map<TypeDocument, DistinctType>()
  const typeOf = (document: TypeDocument): DistinctType => {
    const type = types.get(document)
    /* v8 ignore next -- the reversed list visits a nested type before the type around it. */
    if (type === undefined) throw new Error('missing type occurrence')
    return type
  }
  const nestedTypes = (document: TypeDocument): DistinctType[] =>
    document.parts.filter(part => typeof part !== 'string').map(typeOf)

  // Equal types have equal text and equal nested types. Insertion order puts each type after those inside it.
  const distinct = new Map<string, DistinctType>()
  for (const occurrence of listOccurrences(roots).toReversed()) {
    const { layout, parts } = occurrence.document
    const key = JSON.stringify([layout, ...parts.map(part => typeof part === 'string' ? part : typeOf(part).id)])
    const type = distinct.get(key) ?? { id: distinct.size, first: occurrence, uses: 0, length: 0 }
    type.first = occurrence
    distinct.set(key, type)
    types.set(occurrence.document, type)
  }

  for (const { document } of roots) typeOf(document).uses++
  for (const { first } of distinct.values()) for (const nested of nestedTypes(first.document)) nested.uses++

  const nameOf: TypeNames = document => typeOf(document).name
  const taken = new Set(RESERVED_NAMES)
  const declarations = new Map<string, string[]>()
  for (const type of distinct.values()) {
    const { document, tool, label } = type.first
    for (const part of document.parts) {
      type.length += typeof part === 'string' ? part.length : (nameOf(part) ?? typeOf(part)).length
    }
    const base = `${pascalCase(tool)}${pascalCase(label)}`
    const name = uniqueName(/^[A-Z]/.test(base) ? base : `T${base}`, taken)
    const declared = `type ${name} = `.length + type.length
    if (type.uses * type.length - type.uses * name.length - declared < MIN_SAVED_CHARACTERS) continue
    taken.add(name)
    type.name = name
    declarations.set(tool, [...declarations.get(tool) ?? [], `type ${name} = ${flattenTypeDocument(document, 0, nameOf)}`])
  }
  return { nameOf, declarations }
}
