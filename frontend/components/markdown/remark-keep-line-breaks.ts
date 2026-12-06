interface MdastNode {
  type: string
  value?: string
  children?: MdastNode[]
}

const splitLines = (node: MdastNode): MdastNode[] => {
  const lines = (node.value ?? '').split('\n')
  return lines.flatMap((line, index) => [
    ...(index > 0 ? [{ type: 'break' } satisfies MdastNode] : []),
    ...(line.length > 0 ? [{ type: 'text', value: line } satisfies MdastNode] : []),
  ])
}

const keepBreaks = (node: MdastNode): void => {
  if (!node.children) return
  node.children = node.children.flatMap((child) => {
    if (child.type === 'text' && child.value?.includes('\n')) return splitLines(child)
    keepBreaks(child)
    return [child]
  })
}

/**
 * Turns the soft line breaks inside a paragraph into hard ones in the markdown tree, so text that
 * was laid out line by line keeps its lines. It works on the parsed tree, so tables, lists and
 * code are untouched: only a text node's own newlines change.
 */
export const remarkKeepLineBreaks = () => (tree: MdastNode) => keepBreaks(tree)
