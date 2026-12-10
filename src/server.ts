import { createApp } from "./app";

const port = Number(process.env.PORT || 3000);
createApp().listen(port, () => {
  console.log(`Night Watch listening on http://localhost:${port}  (docs: /docs)`);
  console.log(`Rule compiler: parser first, LLM fallback ${process.env.ANTHROPIC_API_KEY ? "ON" : "OFF (set ANTHROPIC_API_KEY to enable)"}`);
});
