// A Markdown file imported with { type: "text" }: the bundler inlines its text.
declare module "*.md" {
  const text: string;
  export default text;
}
