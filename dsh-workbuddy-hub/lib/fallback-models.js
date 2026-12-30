/**
 * Static model catalog used before the bundled gateway has answered its first
 * `/v1/models` request (and whenever it cannot start). Generated from the
 * gateway on 2026-12-17; regenerate with
 * `node scripts/snapshot-models.mjs`.
 *
 * Only metadata is kept: ids, display names, context/output sizes, modalities,
 * and reasoning tiers. No credential or account data is included.
 *
 * @module dsh-workbuddy-hub/fallback-models
 */

/** @type {ReadonlyArray<object>} */
export const FALLBACK_MODELS = [
  {
    "id": "hy4-preview-f",
    "name": "Hy4 preview",
    "context_length": 1000000,
    "max_output_tokens": 64000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": [
      "high"
    ]
  },
  {
    "id": "hy3",
    "name": "Hy3",
    "context_length": 192000,
    "max_output_tokens": 64000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": [
      "low",
      "high"
    ]
  },
  {
    "id": "deepseek-v4.1-flash",
    "name": "Deepseek-V4.1-Flash",
    "context_length": 1000000,
    "max_output_tokens": 128000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": [
      "low",
      "high",
      "max"
    ]
  },
  {
    "id": "gpt-6-astra",
    "name": "GPT-6-Astra",
    "context_length": 1000000,
    "max_output_tokens": 128000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ]
  },
  {
    "id": "gpt-5.6-sol",
    "name": "GPT-5.6-Sol",
    "context_length": 1000000,
    "max_output_tokens": 128000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ]
  },
  {
    "id": "gpt-5.6-terra",
    "name": "GPT-5.6-Terra",
    "context_length": 1000000,
    "max_output_tokens": 128000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ]
  },
  {
    "id": "gpt-5.6-luna",
    "name": "GPT-5.6-Luna",
    "context_length": 1000000,
    "max_output_tokens": 128000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ]
  },
  {
    "id": "gpt-5.5",
    "name": "GPT-5.5",
    "context_length": 1000000,
    "max_output_tokens": 128000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": [
      "low",
      "medium",
      "high",
      "xhigh"
    ]
  },
  {
    "id": "gpt-5.4",
    "name": "GPT-5.4",
    "context_length": 272000,
    "max_output_tokens": 72000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": [
      "low",
      "medium",
      "high",
      "xhigh"
    ]
  },
  {
    "id": "grok-4.7",
    "name": "Grok-4.7",
    "context_length": 500000,
    "max_output_tokens": 128000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": [
      "low",
      "medium",
      "high",
      "xhigh"
    ]
  },
  {
    "id": "gemini-3.5-flash",
    "name": "Gemini-3.5-Flash",
    "context_length": 1000000,
    "max_output_tokens": 65536,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": []
  },
  {
    "id": "glm-5.3-flash",
    "name": "GLM-5.3-flash",
    "context_length": 1000000,
    "max_output_tokens": 32000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": [
      "low",
      "high",
      "max"
    ]
  },
  {
    "id": "glm-5.3",
    "name": "GLM-5.3",
    "context_length": 1000000,
    "max_output_tokens": 48000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": [
      "low",
      "high",
      "max"
    ]
  },
  {
    "id": "glm-5.2",
    "name": "GLM-5.2",
    "context_length": 1000000,
    "max_output_tokens": 48000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": [
      "high",
      "xhigh"
    ]
  },
  {
    "id": "kimi-k3",
    "name": "Kimi-K3",
    "context_length": 1000000,
    "max_output_tokens": 32000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": []
  },
  {
    "id": "kimi-k2.6",
    "name": "Kimi-K2.6",
    "context_length": 256000,
    "max_output_tokens": 32000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": []
  },
  {
    "id": "kimi-k2.8-preview",
    "name": "Kimi-K2.8-Preview",
    "context_length": 1000000,
    "max_output_tokens": 32000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": [
      "low",
      "high",
      "max"
    ]
  },
  {
    "id": "hy4-flash-free",
    "name": "Hy4 flash",
    "context_length": 1000000,
    "max_output_tokens": 64000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": []
  },
  {
    "id": "space-bunny",
    "name": "Space-Bunny",
    "context_length": 1000000,
    "max_output_tokens": 128000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ]
  },
  {
    "id": "step-5",
    "name": "Step-5",
    "context_length": 1000000,
    "max_output_tokens": 64000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ]
  },
  {
    "id": "minimax-m4",
    "name": "MiniMax-M4",
    "context_length": 1000000,
    "max_output_tokens": 128000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ]
  },
  {
    "id": "minimax-m3.1-flash",
    "name": "MiniMax-M3.1-Flash",
    "context_length": 1000000,
    "max_output_tokens": 128000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": [
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ]
  },
  {
    "id": "mimo-v2.6-pro",
    "name": "MiMo-V2.6-Pro",
    "context_length": 1000000,
    "max_output_tokens": 128000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": []
  },
  {
    "id": "glm-5.4",
    "name": "GLM-5.4",
    "context_length": 1000000,
    "max_output_tokens": 48000,
    "input_modalities": [
      "text",
      "image"
    ],
    "reasoning_efforts": [
      "low",
      "high",
      "max"
    ]
  }
]
