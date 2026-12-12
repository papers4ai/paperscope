export function createPaperShardFetcher(fetchData) {
  const shards = new Map();

  return function fetchShard(path) {
    if (!shards.has(path)) {
      const shard = Promise.resolve().then(async () => {
        const response = await fetchData(path);
        if (!response.ok) throw new Error(`Could not load ${path} (HTTP ${response.status})`);

        const rows = await response.json();
        if (!Array.isArray(rows)) throw new Error(`Expected an array of papers in ${path}`);
        return rows;
      }).catch(error => {
        shards.delete(path);
        throw error;
      });
      shards.set(path, shard);
    }
    return shards.get(path);
  };
}

export function createPaperCollection({ plan, fetchShard, merge }) {
  let state = { rows: [], status: "loading", failedCount: 0, label: null };
  let listener;
  let foreground;
  let running;
  let planFailed = false;
  let failedBatches = [];

  function getState() {
    return { ...state };
  }

  function publish(status, label = null) {
    const failedCount = planFailed ? 1 : failedBatches.reduce((count, batch) => count + batch.paths.length, 0);
    state = { ...state, status, failedCount, label };
    const snapshot = getState();
    if (listener) {
      try {
        Promise.resolve(listener(snapshot)).catch(reportListenerError);
      } catch (error) {
        reportListenerError(error);
      }
    }
    return snapshot;
  }

  function reportListenerError(error) {
    console.error("Paper loading update failed", error);
  }

  async function loadBatch({ label, paths }) {
    publish("loading", label);
    let displayedFirstPath;
    const results = await Promise.allSettled(
      paths.map(async path => {
        const rows = await fetchShard(path);
        if (!displayedFirstPath && !state.rows.length && rows.length) {
          state = { ...state, rows: merge(state.rows, rows) };
          displayedFirstPath = path;
          publish("loading", label);
        }
        return rows;
      }),
    );
    const rows = results.flatMap((result, index) =>
      result.status === "fulfilled" && paths[index] !== displayedFirstPath ? result.value : []);
    const failedPaths = paths.filter((_, index) => results[index].status === "rejected");

    if (rows.length) {
      try {
        state = { ...state, rows: merge(state.rows, rows) };
      } catch (error) {
        console.error("Could not merge paper shard data", error);
        failedBatches.push({ label, paths });
        return;
      }
    }
    if (failedPaths.length) failedBatches.push({ label, paths: failedPaths });
  }

  function start(getBatches) {
    let resolveForeground;
    foreground = new Promise(resolve => { resolveForeground = resolve; });
    running = Promise.resolve().then(async () => {
      planFailed = false;
      failedBatches = [];
      if (state.status !== "loading") publish("loading");

      try {
        const batches = await getBatches();
        for (const [index, batch] of batches.entries()) {
          await loadBatch(batch);
          if (index === 0) resolveForeground(state.rows);
        }
      } catch (error) {
        console.error("Could not plan paper shard loading", error);
        planFailed = true;
      }

      resolveForeground(state.rows);
      running = null;
      return publish(planFailed || failedBatches.length ? "partial" : "ready");
    });
  }

  function load(onUpdate) {
    if (typeof onUpdate === "function") listener = onUpdate;
    if (!foreground) start(plan);
    return running ? foreground : Promise.resolve(state.rows);
  }

  function retry() {
    if (running) return running;
    if (!foreground || planFailed) {
      start(plan);
    } else if (failedBatches.length) {
      const batches = failedBatches;
      start(() => batches);
    }
    return running || Promise.resolve(getState());
  }

  return { load, getState, retry };
}
