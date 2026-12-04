import { defineWorkerConfig } from "cf/config";

export default defineWorkerConfig({
  name: "workpulse-hrms",
  entrypoint: "./cloudflare/worker.py",
  compatibilityDate: "2026-12-05",
  compatibilityFlags: ["python_workers"],
  observability: {
    enabled: true,
    logs: {
      enabled: true,
      invocationLogs: true,
    },
    traces: {
      enabled: true,
    },
  },
  d1Databases: [
    {
      binding: "DB",
      databaseName: "workpulse-hrms-db",
      databaseId: "8a1cafb2-a4fb-4b56-8809-e2f787419572",
    },
  ],
});
