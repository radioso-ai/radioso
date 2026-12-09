import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { Writable } from "node:stream";

import { formatMessage } from "./terminal-theme.mjs";
import { getEnvContract, getProviderCredentialKeys, isRetiredPlaceholder, getProviderRequiredKeys } from "./support/env-contract.mjs";

export const planQuestions = (existingValues = {}, contract = getEnvContract(), options = {}) => {
  const reconfigure = Boolean(options.reconfigure);
  const questions = [];
  const provider = existingValues.LLM_PROVIDER || contract.defaults.LLM_PROVIDER || "openai";
  const asksProviderChoice = reconfigure || !existingValues.LLM_PROVIDER;
  const defaultStorageDriver = existingValues.DOCUMENT_STORAGE_DRIVER
    || (existingValues.DOCUMENT_STORAGE_BUCKET ? "gcs" : contract.defaults.DOCUMENT_STORAGE_DRIVER || "local");

  if (asksProviderChoice) {
    questions.push({
      key: "LLM_PROVIDER",
      prompt: "Choose your default AI provider",
      defaultValue: provider,
      kind: "choice",
      choices: contract.providerOptions,
    });
  }

  const appendProviderQuestions = (selectedProvider, dependencies = []) => {
    const providerRequiredKeys = getProviderRequiredKeys(selectedProvider);
    for (const key of getProviderCredentialKeys(selectedProvider)) {
      const existing = isRetiredPlaceholder(key, existingValues[key]) ? "" : existingValues[key];
      if (reconfigure || !existing) {
        const required = providerRequiredKeys.includes(key);
        const prompt = key === "OPENAI_COMPATIBLE_BASE_URL"
          ? "OpenAI-compatible base URL"
          : required
            ? `Enter ${key}`
            : `Enter ${key} (optional — add later in the app under Settings → Providers)`;
        questions.push({
          key,
          prompt,
          defaultValue: existing || contract.defaults[key] || "",
          secret: key.includes("KEY"),
          required,
          dependsOnAll: dependencies,
        });
      }
    }
  };

  if (asksProviderChoice) {
    for (const option of contract.providerOptions) {
      appendProviderQuestions(option, [{ key: "LLM_PROVIDER", value: option }]);
    }
    questions.push({
      key: "LLM_EMBEDDING_PROVIDER",
      prompt: "Choose an embedding provider",
      defaultValue: ["openai", "openai-compatible", "gemini"].includes(existingValues.LLM_EMBEDDING_PROVIDER)
        ? existingValues.LLM_EMBEDDING_PROVIDER
        : "openai",
      kind: "choice",
      choices: ["openai", "openai-compatible", "gemini"],
      dependsOnAll: [{ key: "LLM_PROVIDER", value: "claude" }],
    });
    for (const option of ["openai", "openai-compatible", "gemini"]) {
      appendProviderQuestions(option, [
        { key: "LLM_PROVIDER", value: "claude" },
        { key: "LLM_EMBEDDING_PROVIDER", value: option },
      ]);
    }
  } else {
    appendProviderQuestions(provider);
  }

  if (reconfigure || !existingValues.DOCUMENT_STORAGE_DRIVER) {
    questions.push({
      key: "DOCUMENT_STORAGE_DRIVER",
      prompt: "Choose document storage for uploaded files",
      defaultValue: defaultStorageDriver,
      kind: "choice",
      choices: ["local", "gcs"],
    });
  }

  const storageDriver = reconfigure
    ? defaultStorageDriver
    : defaultStorageDriver;

  if (reconfigure || (storageDriver === "local" && !existingValues.DOCUMENT_STORAGE_LOCAL_PATH)) {
    questions.push({
      key: "DOCUMENT_STORAGE_LOCAL_PATH",
      prompt: "Local document storage path",
      defaultValue: existingValues.DOCUMENT_STORAGE_LOCAL_PATH || contract.defaults.DOCUMENT_STORAGE_LOCAL_PATH || "../.context/document-storage",
      dependsOn: { key: "DOCUMENT_STORAGE_DRIVER", value: "local" },
    });
  }

  if (reconfigure || (storageDriver === "gcs" && !existingValues.DOCUMENT_STORAGE_BUCKET)) {
    questions.push({
      key: "DOCUMENT_STORAGE_BUCKET",
      prompt: "Document storage bucket name",
      defaultValue: existingValues.DOCUMENT_STORAGE_BUCKET || "",
      dependsOn: { key: "DOCUMENT_STORAGE_DRIVER", value: "gcs" },
    });
  }

  return questions;
};

const validateAnswer = (question, value) => {
  if (question.key.endsWith("_BASE_URL") && value && !/^https?:\/\//.test(value)) {
    return "Enter a full URL starting with http:// or https://";
  }
  if (question.required && !value) {
    return "This value is required.";
  }
  if (question.key === "DOCUMENT_STORAGE_BUCKET" && !value) {
    return "This value is required.";
  }
  return null;
};

export const askHidden = async (promptText, io = {}) => {
  const promptInput = io.input ?? input;
  const promptOutput = io.output ?? output;
  const createInterface = io.createInterface ?? readline.createInterface;
  const isInteractive = Boolean(promptInput.isTTY);
  const hiddenOutput = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });

  promptOutput.write(promptText);
  const rl = createInterface({
    input: promptInput,
    output: isInteractive ? hiddenOutput : promptOutput,
    terminal: isInteractive,
  });
  try {
    const answer = await rl.question("");
    return answer.trim();
  } finally {
    rl.close();
    if (isInteractive) {
      promptOutput.write("\n");
    }
  }
};

export const collectAnswers = async (questions, ansi, io = {}) => {
  const answers = {};
  const plannedKeys = new Set(questions.map((question) => question.key));
  const ask = io.ask ?? (async ({ prompt, defaultValue, secret, choices }) => {
    const label = choices
      ? `${prompt} [${choices.join("/")}] (${defaultValue}): `
      : `${prompt}${defaultValue ? ` (${defaultValue})` : ""}: `;

    if (secret) {
      return askHidden(formatMessage("prompt", label, ansi));
    }

    const rl = readline.createInterface({ input, output });
    try {
      const answer = await rl.question(formatMessage("prompt", label, ansi));
      return answer.trim();
    } finally {
      rl.close();
    }
  });

  const askFollowUp = async (question) => {
    while (true) {
      const answer = (await ask(question)) || question.defaultValue || "";
      const validationError = validateAnswer(question, answer);
      if (validationError) {
        output.write(`${formatMessage("warning", `${validationError}\n`, ansi)}`);
        continue;
      }
      answers[question.key] = answer;
      return;
    }
  };

  for (const question of questions) {
    const dependencies = question.dependsOnAll
      ?? (question.dependsOn ? [question.dependsOn] : []);
    if (dependencies.some((dependency) => answers[dependency.key] !== dependency.value)) {
      continue;
    }

    while (true) {
      const answer = (await ask(question)) || question.defaultValue || "";
      const validationError = validateAnswer(question, answer);
      if (validationError) {
        output.write(`${formatMessage("warning", `${validationError}\n`, ansi)}`);
        continue;
      }
      answers[question.key] = answer;
      if (question.key === "LLM_PROVIDER" && answer !== "claude") {
        answers.LLM_EMBEDDING_PROVIDER = answer;
      }
      if (question.key === "DOCUMENT_STORAGE_DRIVER") {
        if (answer === "gcs" && !plannedKeys.has("DOCUMENT_STORAGE_BUCKET")) {
          await askFollowUp({
            key: "DOCUMENT_STORAGE_BUCKET",
            prompt: "Document storage bucket name",
            defaultValue: answers.DOCUMENT_STORAGE_BUCKET || "",
          });
        }
        if (answer === "local" && !plannedKeys.has("DOCUMENT_STORAGE_LOCAL_PATH")) {
          await askFollowUp({
            key: "DOCUMENT_STORAGE_LOCAL_PATH",
            prompt: "Local document storage path",
            defaultValue: answers.DOCUMENT_STORAGE_LOCAL_PATH || "../.context/document-storage",
          });
        }
      }
      break;
    }
  }

  if (answers.DOCUMENT_STORAGE_DRIVER === "local") {
    answers.DOCUMENT_STORAGE_BUCKET = "";
  }
  if (answers.DOCUMENT_STORAGE_DRIVER === "gcs") {
    answers.DOCUMENT_STORAGE_LOCAL_PATH = "";
  }
  return answers;
};
