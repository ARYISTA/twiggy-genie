import type { McpServer, ToolAnnotations, ToolCallback } from "@modelcontextprotocol/server";
import type { z } from "zod";
import type { Commerce } from "@twiggy/commerce";
import { toCommerceError } from "../../errors.ts";
import { publish } from "./publish.ts";

type Definition<Input extends z.ZodObject, Output extends z.ZodObject> = {
  name: string;
  title: string;
  description: string;
  input: Input;
  output: Output;
  annotations: ToolAnnotations;
  /** Calls one commerce service. Rules belong there, not here. */
  run: (ctx: Commerce, userId: string, input: z.output<Input>) => Promise<z.output<Output>>;
};

const asText = (value: unknown) => [{ type: "text" as const, text: JSON.stringify(value) }];

export const defineTool = <Input extends z.ZodObject, Output extends z.ZodObject>(
  tool: Definition<Input, Output>,
) => {
  const published = [publish(tool.input), publish(tool.output)] as const;
  return (server: McpServer, ctx: Commerce, userId: string) => {
    const [inputSchema, outputSchema] = published;
    const call = async (input: z.output<Input>) => {
      try {
        const result = await tool.run(ctx, userId, input);
        // The text repeats the data for clients that do not read structured content.
        return { content: asText(result), structuredContent: result };
      } catch (error) {
        const { code, message, details } = toCommerceError(error);
        return {
          isError: true as const,
          content: asText({ error: { code, message, ...(details && { details }) } }),
        };
      }
    };
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema,
        outputSchema,
        annotations: { openWorldHint: false, ...tool.annotations },
      },
      // The SDK's callback type cannot be resolved for a generic schema. `Definition` already checks each tool's types.
      call as unknown as ToolCallback<Input, Output>,
    );
  };
};
