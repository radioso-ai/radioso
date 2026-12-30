// Adapter barrel: the readers of a JSON object a model is still writing, which the defaults
// package owns and the chat services read structured completions with.
export {
  decodeJsonStringPrefix,
  findJsonStringEnd,
  findTopLevelStringFieldStart,
  parseFieldsBeforeTopLevelField,
} from "@radioso/conversation-defaults";
