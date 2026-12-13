import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";

const app = createApp();

describe("Swagger and OpenAPI documentation", () => {
  it("serves the Swagger UI", async () => {
    const response = await request(app).get("/api/v1/docs/");

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.text).toContain("DuoQuiz API Docs");
  });

  it("documents implemented modules and Bearer authentication only", async () => {
    const response = await request(app).get("/api/v1/openapi.json");

    expect(response.status).toBe(200);
    expect(response.body.components.securitySchemes.BearerAuth).toMatchObject({
      type: "http",
      scheme: "bearer",
      bearerFormat: "JWT",
    });
    expect(response.body.paths["/api/v1/auth/register"]).toBeDefined();
    expect(
      response.body.paths["/api/v1/auth/register"].post.requestBody.content["application/json"].example,
    ).toEqual({
      email: "student.demo@example.com",
      password: "DemoPassword123!",
      fullName: "Nguyễn Văn Demo",
    });
    expect(
      response.body.paths["/api/v1/subjects"].post.responses[201].content["application/json"].example.subject,
    ).toMatchObject({ name: "Cơ sở dữ liệu", color: "#4F46E5" });
    expect(response.body.paths["/api/v1/users/me"].get.security).toEqual([{ BearerAuth: [] }]);
    expect(response.body.paths["/api/v1/subjects"].get.security).toEqual([{ BearerAuth: [] }]);
    expect(response.body.paths["/api/v1/documents/limits"].get.security).toEqual([{ BearerAuth: [] }]);
    expect(response.body.components.schemas.DocumentLimits).toBeDefined();
    expect(response.body.paths["/api/v1/quizzes/generate"].post.security).toEqual([{ BearerAuth: [] }]);
    expect(response.body.paths["/api/v1/attempts/{attemptId}/answers"].post.security).toEqual([{ BearerAuth: [] }]);
    expect(response.body.paths["/api/v1/questions/{questionId}/flags"].post.security).toEqual([{ BearerAuth: [] }]);
    expect(response.body.paths["/api/v1/telemetry/source-opened"].post.security).toEqual([{ BearerAuth: [] }]);
    expect(response.body.paths["/api/v1/reviews/due"].get.security).toEqual([{ BearerAuth: [] }]);
    expect(response.body.paths["/api/v1/reviews/{questionId}/answer"].post.security).toEqual([{ BearerAuth: [] }]);
  });
});
