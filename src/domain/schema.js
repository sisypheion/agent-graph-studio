/* Shared state schema defaults and allowed field enums. */
(function (AGS) {
  'use strict';

  const DEFAULT_SCHEMA = [
    { key: 'messages', type: 'messages', reducer: 'add_messages' },
    { key: 'intake', type: 'str', reducer: null },
    { key: 'category', type: 'str', reducer: null },
    { key: 'confidence', type: 'any', reducer: null },
    { key: 'user_id', type: 'str', reducer: null },
    { key: 'tool_result', type: 'any', reducer: null },
    { key: 'user_memory', type: 'dict', reducer: null },
    { key: 'memory_used', type: 'list', reducer: null },
    { key: 'info_status', type: 'str', reducer: null },
    { key: 'missing_info', type: 'list', reducer: null },
    { key: 'questions', type: 'list', reducer: null },
    { key: 'answers', type: 'dict', reducer: null },
    { key: 'asked_fields', type: 'list', reducer: 'add' },
    { key: 'clarify_round', type: 'int', reducer: null },
    { key: 'resume_target', type: 'str', reducer: null },
  ];
  const SCHEMA_TYPES = ['str', 'int', 'float', 'bool', 'list', 'dict', 'any', 'messages'];
  const SCHEMA_REDUCERS = ['none', 'add', 'add_messages'];

  AGS.domain = AGS.domain || {};
  AGS.domain.schema = { DEFAULT_SCHEMA, SCHEMA_TYPES, SCHEMA_REDUCERS };
})(globalThis.AGS = globalThis.AGS || {});
