import { z } from "zod/v3";

export const AssistantConfigurable = z
  .object({
    thread_id: z.string().optional(),
    thread_ts: z.string().optional(),
  })
  .catchall(z.unknown());

export const AssistantConfig = z
  .object({
    tags: z.array(z.string()).optional(),
    recursion_limit: z.number().int().optional(),
    configurable: AssistantConfigurable.optional(),
  })
  .catchall(z.unknown())
  .describe("The configuration of an assistant.");

export const Assistant = z.object({
  assistant_id: z.string().uuid(),
  graph_id: z.string(),
  config: AssistantConfig,
  created_at: z.string(),
  updated_at: z.string(),
  metadata: z.object({}).catchall(z.any()),
});

export const AssistantCreate = z
  .object({
    assistant_id: z
      .string()
      .uuid()
      .describe("The ID of the assistant. If not provided, an ID is generated.")
      .optional(),
    graph_id: z.string().describe("The graph to use."),
    config: AssistantConfig.optional(),
    context: z.unknown().optional(),
    metadata: z
      .object({})
      .catchall(z.unknown())
      .describe("Metadata for the assistant.")
      .optional(),
    if_exists: z
      .union([z.literal("raise"), z.literal("do_nothing")])
      .optional(),
    name: z.string().optional(),
    description: z.string().optional(),
  })
  .describe("Payload for creating an assistant.");

export const AssistantPatch = z
  .object({
    graph_id: z.string().describe("The graph to use.").optional(),
    config: AssistantConfig.optional(),
    context: z.unknown().optional(),
    name: z.string().optional(),
    description: z.string().optional(),
    metadata: z
      .object({})
      .catchall(z.any())
      .describe("Metadata to merge with existing assistant metadata.")
      .optional(),
  })
  .describe("Payload for updating an assistant.");

export const Config = z.object({
  tags: z.array(z.string()).optional(),
  recursion_limit: z.number().int().optional(),
  configurable: z.object({}).catchall(z.any()).optional(),
});

export const Cron = z.object({
  cron_id: z.string().uuid(),
  thread_id: z.string().uuid(),
  end_time: z.string(),
  schedule: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  payload: z.object({}).catchall(z.any()),
});

export const CheckpointSchema = z.object({
  checkpoint_id: z.string().uuid().optional(),
  checkpoint_ns: z.string().nullish(),
  checkpoint_map: z.record(z.unknown()).nullish(),
});

export const CronCreate = z
  .object({
    thread_id: z.string().uuid(),
    assistant_id: z.string().uuid(),
    checkpoint_id: z.string().optional(),
    input: z
      .union([
        z.array(z.object({}).catchall(z.any())),
        z.object({}).catchall(z.any()),
      ])
      .optional(),
    metadata: z
      .object({})
      .catchall(z.any())
      .describe("Metadata for the run.")
      .optional(),
    config: AssistantConfig.optional(),
    context: z.unknown().optional(),
    webhook: z.string().optional(),
    interrupt_before: z.union([z.enum(["*"]), z.array(z.string())]).optional(),
    interrupt_after: z.union([z.enum(["*"]), z.array(z.string())]).optional(),
    multitask_strategy: z
      .enum(["reject", "rollback", "interrupt", "enqueue"])
      .optional(),
  })
  .describe("Payload for creating a cron.");

export const CronSearch = z
  .object({
    assistant_id: z.string().uuid().optional(),
    thread_id: z.string().uuid().optional(),
    limit: z
      .number()
      .int()
      .gte(1)
      .lte(1000)
      .describe("Maximum number to return.")
      .optional(),
    offset: z
      .number()
      .int()
      .gte(0)
      .describe("Offset to start from.")
      .optional(),
  })
  .describe("Payload for listing crons");

export const GraphSchema = z.object({
  graph_id: z.string(),
  input_schema: z.object({}).catchall(z.any()).optional(),
  output_schema: z.object({}).catchall(z.any()).optional(),
  state_schema: z.object({}).catchall(z.any()),
  config_schema: z.object({}).catchall(z.any()),
});

export const Run = z.object({
  run_id: z.string().uuid(),
  thread_id: z.string().uuid(),
  assistant_id: z.string().uuid(),
  created_at: z.string(),
  updated_at: z.string(),
  status: z.enum([
    "pending",
    "running",
    "error",
    "success",
    "timeout",
    "interrupted",
  ]),
  metadata: z.object({}).catchall(z.any()),
  kwargs: z.object({}).catchall(z.any()),
  multitask_strategy: z.enum(["reject", "rollback", "interrupt", "enqueue"]),
});

export const CommandSchema = z.object({
  goto: z
    .union([
      z.union([
        z.string(),
        z.object({ node: z.string(), input: z.unknown().optional() }),
      ]),
      z.array(
        z.union([
          z.string(),
          z.object({ node: z.string(), input: z.unknown().optional() }),
        ])
      ),
    ])
    .optional(),
  update: z
    .union([z.record(z.unknown()), z.array(z.tuple([z.string(), z.unknown()]))])
    .optional(),
  resume: z.unknown().optional(),
});

export const LangsmithTracer = z.object({
  project_name: z.string().optional(),
  example_id: z.string().optional(),
});

export const RunCreate = z
  .object({
    assistant_id: z.union([z.string().uuid(), z.string()]),
    checkpoint_id: z.string().optional(),
    checkpoint: CheckpointSchema.optional(),
    input: z.union([z.unknown(), z.null()]).optional(),
    command: CommandSchema.optional(),
    strict_resume: z.boolean().optional(),
    metadata: z
      .object({})
      .catchall(z.any())
      .describe("Metadata for the run.")
      .optional(),
    context: z.unknown().optional(),
    config: AssistantConfig.optional(),
    webhook: z.string().optional(),
    interrupt_before: z.union([z.enum(["*"]), z.array(z.string())]).optional(),
    interrupt_after: z.union([z.enum(["*"]), z.array(z.string())]).optional(),
    on_disconnect: z
      .enum(["cancel", "continue"])
      .optional()
      .default("continue"),
    multitask_strategy: z
      .enum(["reject", "rollback", "interrupt", "enqueue"])
      .optional(),
    stream_mode: z
      .union([
        z.array(
          z.enum([
            "values",
            "messages",
            "messages-tuple",
            "updates",
            "events",
            "tasks",
            "checkpoints",
            "debug",
            "custom",
            "tools",
            "lifecycle",
          ])
        ),
        z.enum([
          "values",
          "messages",
          "messages-tuple",
          "updates",
          "events",
          "tasks",
          "checkpoints",
          "debug",
          "custom",
          "tools",
          "lifecycle",
        ]),
      ])
      .optional(),
    stream_subgraphs: z.boolean().optional(),
    stream_resumable: z.boolean().optional(),
    after_seconds: z.number().optional(),
    if_not_exists: z.enum(["reject", "create"]).optional(),
    on_completion: z.enum(["delete", "keep"]).optional(),
    feedback_keys: z.array(z.string()).optional(),
    langsmith_tracer: LangsmithTracer.optional(),
  })
  .describe("Payload for creating a stateful run.");

export const RunBatchCreate = z
  .array(RunCreate)
  .min(1)
  .describe("Payload for creating a batch of runs.");

export const SearchResult = z
  .object({
    metadata: z
      .object({})
      .catchall(z.any())
      .describe("Metadata to search for.")
      .optional(),
    limit: z
      .number()
      .int()
      .gte(1)
      .lte(1000)
      .describe("Maximum number to return.")
      .optional(),
    offset: z
      .number()
      .int()
      .gte(0)
      .describe("Offset to start from.")
      .optional(),
  })
  .describe("Payload for listing runs.");

export const AssistantSearchRequest = z
  .object({
    metadata: z
      .object({})
      .catchall(z.any())
      .describe("Metadata to search for.")
      .optional(),
    graph_id: z.string().describe("Filter by graph ID.").optional(),
    name: z
      .string()
      .describe(
        "Filter by name. The filtering logic will match assistants where 'name' is a substring (case insensitive) of the assistant name."
      )
      .optional(),
    limit: z
      .number()
      .int()
      .gte(1)
      .lte(1000)
      .describe("Maximum number to return.")
      .optional(),
    offset: z
      .number()
      .int()
      .gte(0)
      .describe("Offset to start from.")
      .optional(),
    sort_by: z
      .enum(["assistant_id", "graph_id", "created_at", "updated_at", "name"])
      .optional(),
    sort_order: z.enum(["asc", "desc"]).optional(),
    select: z.array(z.string()).optional(),
  })
  .describe("Payload for listing assistants.");

export const AssistantCountRequest = z
  .object({
    metadata: z
      .record(z.unknown())
      .describe("Metadata to search for.")
      .optional(),
    graph_id: z.string().describe("Filter by graph ID.").optional(),
    name: z.string().describe("Filter by name.").optional(),
  })
  .describe("Payload for counting assistants.");

export const ThreadCountRequest = z
  .object({
    metadata: z
      .record(z.unknown())
      .describe("Metadata to search for.")
      .optional(),

    status: z
      .enum(["idle", "busy", "interrupted", "error"])
      .describe("Filter by thread status.")
      .optional(),

    values: z
      .record(z.unknown())
      .describe("Filter by thread values.")
      .optional(),
  })
  .describe("Payload for counting threads.");

export const ThreadSearchRequest = z
  .object({
    metadata: z
      .record(z.unknown())
      .describe("Metadata to search for.")
      .optional(),
    ids: z
      .array(z.string().uuid())
      .describe("Filter by thread IDs.")
      .optional(),
    status: z
      .enum(["idle", "busy", "interrupted", "error"])
      .describe("Filter by thread status.")
      .optional(),
    values: z
      .record(z.unknown())
      .describe("Filter by thread values.")
      .optional(),
    limit: z
      .number()
      .int()
      .gte(1)
      .lte(1000)
      .describe("Maximum number to return.")
      .optional(),
    offset: z
      .number()
      .int()
      .gte(0)
      .describe("Offset to start from.")
      .optional(),
    sort_by: z
      .enum(["thread_id", "status", "created_at", "updated_at"])
      .describe("Sort by field.")
      .optional(),
    sort_order: z.enum(["asc", "desc"]).describe("Sort order.").optional(),
    select: z.array(z.string()).optional(),
  })
  .describe("Payload for listing threads.");

export const Thread = z.object({
  thread_id: z.string().uuid(),
  created_at: z.string(),
  updated_at: z.string(),
  metadata: z.record(z.unknown()).optional(),
  status: z.enum(["idle", "busy", "interrupted", "error"]).optional(),
});

export const ThreadCreate = z
  .object({
    supersteps: z
      .array(
        z.object({
          updates: z.array(
            z.object({
              values: z.unknown().nullish(),
              command: CommandSchema.nullish(),
              as_node: z.string(),
            })
          ),
        })
      )
      .describe("The supersteps to apply to the thread.")
      .optional(),
    thread_id: z
      .string()
      .uuid()
      .describe("The ID of the thread. If not provided, an ID is generated.")
      .optional(),
    metadata: z
      .object({})
      .catchall(z.any())
      .describe("Metadata for the thread.")
      .optional(),
    if_exists: z
      .union([z.literal("raise"), z.literal("do_nothing")])
      .optional(),
  })
  .describe("Payload for creating a thread.");

export const ThreadPatch = z
  .object({
    metadata: z
      .object({})
      .catchall(z.any())
      .describe("Metadata to merge with existing thread metadata.")
      .optional(),
  })
  .describe("Payload for patching a thread.");

export const ThreadState = z.object({
  values: z.union([
    z.array(z.object({}).catchall(z.any())),
    z.object({}).catchall(z.any()),
  ]),
  next: z.array(z.string()),
  checkpoint_id: z.string(),
  metadata: z.object({}).catchall(z.any()),
  created_at: z.string(),
  parent_checkpoint_id: z.string(),
});

export const ThreadStatePatch = z
  .object({ metadata: z.object({}).catchall(z.any()) })
  .describe("Payload for patching state of a thread.");

export const ThreadStateSearch = z.object({
  limit: z
    .number()
    .int()
    .gte(1)
    .lte(1000)
    .describe("The maximum number of states to return.")
    .optional(),
  before: z
    .string()
    .describe("Return states before this checkpoint ID.")
    .optional(),
  metadata: z
    .object({})
    .catchall(z.any())
    .describe("Filter states by metadata key-value pairs.")
    .optional(),
});

export const ThreadStateUpdate = z
  .object({
    values: z
      .union([
        z.record(z.string(), z.unknown()),
        z.array(z.record(z.string(), z.unknown())),
      ])
      .nullish(),
    as_node: z.string().optional(),
    checkpoint_id: z.string().optional(),
    checkpoint: CheckpointSchema.nullish(),
  })
  .describe("Payload for adding state to a thread.");

export const ThreadStateSelectField = z.union([
  z.enum([
    "values",
    "next",
    "tasks",
    "checkpoint",
    "metadata",
    "created_at",
    "parent_checkpoint",
    "interrupts",
  ]),
  z.string().regex(/^values\.[A-Za-z0-9_-]+$/),
]);

/** `select` as a query parameter: a single field, or the field repeated. */
export const ThreadStateSelectQuery = z
  .union([ThreadStateSelectField, z.array(ThreadStateSelectField)])
  .optional()
  .transform((value) => [value ?? []].flat());

export const ThreadHistoryRequest = z.object({
  limit: z.number().optional().default(10),
  before: z
    .union([Config, z.string()])
    .describe(
      "Return states before this checkpoint config. A checkpoint ID string is deprecated and will be removed in 2.0.0."
    )
    .optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  checkpoint: z
    .object({
      checkpoint_id: z.string().uuid().optional(),
      checkpoint_ns: z.string().optional(),
      checkpoint_map: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
  select: z.array(ThreadStateSelectField).optional(),
});

export const ThreadPatchRequest = z.object({
  metadata: z.record(z.string(), z.unknown()),
});

export const AssistantLatestVersion = z.object({
  version: z.number(),
});

export const StoreListNamespaces = z.object({
  prefix: z.array(z.string()).optional(),
  suffix: z.array(z.string()).optional(),
  max_depth: z.number().optional(),
  limit: z.number().default(100).optional(),
  offset: z.number().default(0).optional(),
});

export const StoreSearchItems = z.object({
  namespace_prefix: z.array(z.string()),
  filter: z.record(z.unknown()).optional(),
  limit: z.number().default(10).optional(),
  offset: z.number().default(0).optional(),
  query: z.string().optional(),
});

export const StorePutItem = z.object({
  namespace: z.array(z.string()),
  key: z.string(),
  value: z.record(z.unknown()),
});

export const StoreDeleteItem = z.object({
  namespace: z.array(z.string()).optional(),
  key: z.string(),
});

export const StoreGetItem = z.object({
  namespace: z
    .string()
    .optional()
    .transform((value) => value?.split(".") ?? []),
  key: z.string(),
});

export const coercedBoolean = z.string().transform((val) => {
  const lower = val.toLowerCase();
  return lower === "true" || lower === "1" || lower === "yes";
});

// JS SDKs before 1.12 send several stream modes as one JSON array.
export const parseStreamMode = (value: string): string[] => {
  if (!value.startsWith("[")) return value ? [value] : [];
  try {
    return JSON.parse(value);
  } catch {
    return [value];
  }
};

const StreamNamespaces = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((value) =>
    value == null ? undefined : [...new Set([value].flat())]
  )
  .refine((namespaces) => (namespaces?.length ?? 0) <= 32, {
    message: "At most 32 distinct namespaces",
  })
  .refine(
    (namespaces) =>
      namespaces?.every(
        (namespace) => namespace === "" || !namespace.split("|").includes("")
      ) ?? true,
    { message: "A namespace other than the root graph's has an empty segment" }
  );

export const RunStreamQuery = z.object({ namespace: StreamNamespaces });

export const JoinStreamQuery = z.object({
  cancel_on_disconnect: coercedBoolean.optional(),
  checkpoint_id: z.string().uuid().optional(),
  stream_mode: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((value) => [value ?? []].flat().flatMap(parseStreamMode)),
  namespace: StreamNamespaces,
});
