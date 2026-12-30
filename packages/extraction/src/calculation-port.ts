/** The calculator (ADR-0079) with the two clients it asks through. An entry of its own: the index of this package loads a PDF library and a native canvas. */
export * from './calculation/index.js';
export { OllamaClient, hasRemoteMarker, verifyLocalModel } from './ollama-vision/client.js';
export { OpenAiChatError, OpenAiClient } from './openai-chat/client.js';
