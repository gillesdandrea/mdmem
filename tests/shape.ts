import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** The shape files in docs/schemas/, one per schema id, and a comparison of real output with them (rule C7). */

/** The part of JSON Schema the shape files use. */
export interface Shape {
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  properties?: Record<string, Shape>;
  required?: string[];
  additionalProperties?: boolean;
  items?: Shape;
}

export const SHAPES = join(import.meta.dir, "..", "docs", "schemas");

/** The shape file of schema id `id`, such as mdmem.list/1 in docs/schemas/mdmem.list.1.json. */
export async function shapeOf(id: string): Promise<Shape> {
  const file = join(SHAPES, `${id.replace("/", ".")}.json`);
  return JSON.parse(await readFile(file, "utf-8")) as Shape;
}

function typeOf(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return "array";
  }
  if (Number.isInteger(value)) {
    return "integer";
  }
  return typeof value;
}

/** Where `value` departs from `shape`, one line per difference; none when it matches. */
export function mismatches(value: unknown, shape: Shape, path = "$"): string[] {
  if ("const" in shape && value !== shape.const) {
    return [
      `${path}: ${JSON.stringify(value)} is not ${JSON.stringify(shape.const)}`,
    ];
  }
  if (shape.enum !== undefined && !shape.enum.includes(value)) {
    return [
      `${path}: ${JSON.stringify(value)} is not one of ${JSON.stringify(shape.enum)}`,
    ];
  }
  const types = shape.type === undefined ? [] : [shape.type].flat();
  const type = typeOf(value);
  if (
    types.length > 0 &&
    !types.includes(type) &&
    !(type === "integer" && types.includes("number"))
  ) {
    return [`${path}: ${type}, not ${types.join(" or ")}`];
  }
  const { items, properties } = shape;
  if (type === "array" && items !== undefined) {
    return (value as unknown[]).flatMap((item, i) =>
      mismatches(item, items, `${path}[${i}]`)
    );
  }
  if (type === "object" && properties !== undefined) {
    const object = value as Record<string, unknown>;
    return [
      ...(shape.required ?? [])
        .filter((key) => !(key in object))
        .map((key) => `${path}.${key}: missing`),
      ...Object.entries(object).flatMap(([key, field]) => {
        const property = properties[key];
        return property === undefined
          ? [`${path}.${key}: not in the shape`]
          : mismatches(field, property, `${path}.${key}`);
      }),
    ];
  }
  return [];
}
