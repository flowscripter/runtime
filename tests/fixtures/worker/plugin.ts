import { createComponentPlugin } from "@flowscripter/plugin-api";
import type {
  ComponentFactory,
  DataEntry,
  Datastore,
  StructuredValue,
} from "@flowscripter/plugin-api";

export interface SummaryConfig {
  readonly label: string;
}

// A component plugin that only uses plugin-api: it reads every datastore's entries through the
// registry, resolves their data models, logs and writes a summary, and serves copies of the entries.
const datastoreFactory: ComponentFactory<SummaryConfig, Datastore> = {
  defaultConfig: { label: "summary" },
  async create(context, config) {
    const { logger, output, registry } = context;
    logger.debug(() => `summarising for ${config.label}`);

    const rows: StructuredValue[] = [];
    const entries: DataEntry[] = [];
    for await (const { handle, kind } of registry.getAllDatastores()) {
      const store = await registry.getDatastore(handle);
      for await (const entry of store!.getAllDataEntries()) {
        const model = await registry.getDataModel(entry.modelHandle);
        rows.push({
          store: handle,
          kind,
          model: entry.modelHandle,
          modelConfig: (model?.config ?? null) as StructuredValue,
        });
        entries.push({ modelHandle: entry.modelHandle });
      }
    }

    if ((await registry.getDatastore("missing")) === undefined) {
      const cause = new Error("not registered");
      const error = new Error("lookup failed", { cause });
      cause.cause = error;
      logger.error("lookup failed", { handle: "missing" }, error);
    }
    logger.info("summarised", { label: config.label, count: rows.length });
    output.write({ label: config.label, rows });

    return {
      config,
      async *getAllDataEntries() {
        yield* entries;
      },
      async dispose() {
        logger.info("disposed", { label: config.label });
      },
    };
  },
};

export default createComponentPlugin({
  datastoreFactory,
  componentName: "Worker Test Summary",
});
