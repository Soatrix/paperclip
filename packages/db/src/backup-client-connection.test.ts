import { describe, expect, it } from "vitest";
import { postgresClientConnection } from "./backup-lib.js";

describe("postgresClientConnection", () => {
  it("moves the decoded password from the arguments to the environment", () => {
    expect(postgresClientConnection("postgres://user:p%40ss%2Fword@db:5432/app?sslmode=require")).toEqual({
      dbname: "postgres://user@db:5432/app?sslmode=require",
      env: { PGPASSWORD: "p@ss/word" },
    });
  });

  it("leaves a connection without a password unchanged", () => {
    for (const value of ["postgres://user@db/app", "postgres:///app?host=/var/run/postgresql", "host=db dbname=app"]) {
      expect(postgresClientConnection(value)).toEqual({ dbname: value, env: {} });
    }
  });
});
