/**
 * Default local-model catalogues served to clients until an admin saves a newer
 * list in the admin "本地模型" tab. Each entry carries the editable fields
 * (name, size, description, 2 domestic + 2 international addresses) plus the
 * metadata the client needs to load the model; extra fields are preserved by
 * the admin editor. Generated from the app's built-in catalogues.
 */
export const DEFAULT_LLM_MODELS: unknown[] = [
  {
    "id": "qwen3-4b-q4km",
    "kind": "llm",
    "paramsB": 4,
    "quantization": "Q4_K_M",
    "contextTokens": 32768,
    "toolCalling": true,
    "license": "Apache-2.0",
    "name": "Qwen3 4B (Q4_K_M)",
    "sizeGB": 2.5,
    "description": "4B · Q4_K_M · Apache-2.0",
    "cn1": "https://www.modelscope.cn/api/v1/models/Qwen/Qwen3-4B-GGUF/repo?Revision=master&FilePath=Qwen3-4B-Q4_K_M.gguf",
    "cn2": "https://hf-mirror.com/Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf",
    "intl1": "https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf",
    "intl2": ""
  },
  {
    "id": "qwen3-8b-q4km",
    "kind": "llm",
    "paramsB": 8,
    "quantization": "Q4_K_M",
    "contextTokens": 32768,
    "toolCalling": true,
    "license": "Apache-2.0",
    "name": "Qwen3 8B (Q4_K_M)",
    "sizeGB": 4.7,
    "description": "8B · Q4_K_M · Apache-2.0",
    "cn1": "https://www.modelscope.cn/api/v1/models/Qwen/Qwen3-8B-GGUF/repo?Revision=master&FilePath=Qwen3-8B-Q4_K_M.gguf",
    "cn2": "https://hf-mirror.com/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf",
    "intl1": "https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf",
    "intl2": ""
  },
  {
    "id": "qwen3-14b-q4km",
    "kind": "llm",
    "paramsB": 14,
    "quantization": "Q4_K_M",
    "contextTokens": 32768,
    "toolCalling": true,
    "license": "Apache-2.0",
    "name": "Qwen3 14B (Q4_K_M)",
    "sizeGB": 8.5,
    "description": "14B · Q4_K_M · Apache-2.0",
    "cn1": "https://www.modelscope.cn/api/v1/models/Qwen/Qwen3-14B-GGUF/repo?Revision=master&FilePath=Qwen3-14B-Q4_K_M.gguf",
    "cn2": "https://hf-mirror.com/Qwen/Qwen3-14B-GGUF/resolve/main/Qwen3-14B-Q4_K_M.gguf",
    "intl1": "https://huggingface.co/Qwen/Qwen3-14B-GGUF/resolve/main/Qwen3-14B-Q4_K_M.gguf",
    "intl2": ""
  },
  {
    "id": "qwen3-30b-a3b-q4km",
    "kind": "llm",
    "paramsB": 30,
    "quantization": "Q4_K_M",
    "contextTokens": 32768,
    "toolCalling": true,
    "license": "Apache-2.0",
    "name": "Qwen3 30B-A3B (Q4_K_M)",
    "sizeGB": 18,
    "description": "30B · Q4_K_M · Apache-2.0",
    "cn1": "https://www.modelscope.cn/api/v1/models/Qwen/Qwen3-30B-A3B-GGUF/repo?Revision=master&FilePath=Qwen3-30B-A3B-Q4_K_M.gguf",
    "cn2": "https://hf-mirror.com/Qwen/Qwen3-30B-A3B-GGUF/resolve/main/Qwen3-30B-A3B-Q4_K_M.gguf",
    "intl1": "https://huggingface.co/Qwen/Qwen3-30B-A3B-GGUF/resolve/main/Qwen3-30B-A3B-Q4_K_M.gguf",
    "intl2": ""
  },
  {
    "id": "phi-3.5-mini-instruct-q4km",
    "kind": "llm",
    "paramsB": 3.8,
    "quantization": "Q4_K_M",
    "contextTokens": 131072,
    "toolCalling": true,
    "license": "MIT",
    "name": "Phi-3.5 mini Instruct (Q4_K_M)",
    "sizeGB": 2.4,
    "description": "3.8B · Q4_K_M · MIT",
    "cn1": "",
    "cn2": "https://hf-mirror.com/bartowski/Phi-3.5-mini-instruct-GGUF/resolve/main/Phi-3.5-mini-instruct-Q4_K_M.gguf",
    "intl1": "https://huggingface.co/bartowski/Phi-3.5-mini-instruct-GGUF/resolve/main/Phi-3.5-mini-instruct-Q4_K_M.gguf",
    "intl2": ""
  },
  {
    "id": "phi-4-mini-instruct-q4km",
    "kind": "llm",
    "paramsB": 3.8,
    "quantization": "Q4_K_M",
    "contextTokens": 131072,
    "toolCalling": true,
    "license": "MIT",
    "name": "Phi-4 mini Instruct (Q4_K_M)",
    "sizeGB": 2.5,
    "description": "3.8B · Q4_K_M · MIT",
    "cn1": "",
    "cn2": "https://hf-mirror.com/unsloth/Phi-4-mini-instruct-GGUF/resolve/main/Phi-4-mini-instruct-Q4_K_M.gguf",
    "intl1": "https://huggingface.co/unsloth/Phi-4-mini-instruct-GGUF/resolve/main/Phi-4-mini-instruct-Q4_K_M.gguf",
    "intl2": ""
  },
  {
    "id": "gemma-4-e4b-it-q4km",
    "kind": "llm",
    "paramsB": 4.5,
    "quantization": "Q4_K_M",
    "contextTokens": 131072,
    "toolCalling": true,
    "license": "Apache-2.0",
    "name": "Gemma 4 E4B IT (Q4_K_M)",
    "sizeGB": 5.3,
    "description": "4.5B · Q4_K_M · Apache-2.0",
    "cn1": "",
    "cn2": "https://hf-mirror.com/bartowski/google_gemma-4-E4B-it-GGUF/resolve/main/google_gemma-4-E4B-it-Q4_K_M.gguf",
    "intl1": "https://huggingface.co/bartowski/google_gemma-4-E4B-it-GGUF/resolve/main/google_gemma-4-E4B-it-Q4_K_M.gguf",
    "intl2": ""
  },
  {
    "id": "gemma-4-12b-it-q4km",
    "kind": "llm",
    "paramsB": 12,
    "quantization": "Q4_K_M",
    "contextTokens": 131072,
    "toolCalling": true,
    "license": "Apache-2.0",
    "name": "Gemma 4 12B IT (Q4_K_M)",
    "sizeGB": 7.7,
    "description": "12B · Q4_K_M · Apache-2.0",
    "cn1": "",
    "cn2": "https://hf-mirror.com/bartowski/gemma-4-12B-it-GGUF/resolve/main/gemma-4-12B-it-Q4_K_M.gguf",
    "intl1": "https://huggingface.co/bartowski/gemma-4-12B-it-GGUF/resolve/main/gemma-4-12B-it-Q4_K_M.gguf",
    "intl2": ""
  },
  {
    "id": "deepseek-r1-distill-qwen-1.5b-q4km",
    "kind": "llm",
    "paramsB": 1.5,
    "quantization": "Q4_K_M",
    "contextTokens": 131072,
    "toolCalling": false,
    "license": "MIT",
    "name": "DeepSeek-R1 Distill Qwen 1.5B (Q4_K_M)",
    "sizeGB": 1.1,
    "description": "1.5B · Q4_K_M · MIT",
    "cn1": "",
    "cn2": "https://hf-mirror.com/unsloth/DeepSeek-R1-Distill-Qwen-1.5B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-1.5B-Q4_K_M.gguf",
    "intl1": "https://huggingface.co/unsloth/DeepSeek-R1-Distill-Qwen-1.5B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-1.5B-Q4_K_M.gguf",
    "intl2": ""
  },
  {
    "id": "deepseek-r1-distill-qwen-7b-q4km",
    "kind": "llm",
    "paramsB": 7,
    "quantization": "Q4_K_M",
    "contextTokens": 131072,
    "toolCalling": false,
    "license": "MIT",
    "name": "DeepSeek-R1 Distill Qwen 7B (Q4_K_M)",
    "sizeGB": 4.7,
    "description": "7B · Q4_K_M · MIT",
    "cn1": "",
    "cn2": "https://hf-mirror.com/unsloth/DeepSeek-R1-Distill-Qwen-7B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-7B-Q4_K_M.gguf",
    "intl1": "https://huggingface.co/unsloth/DeepSeek-R1-Distill-Qwen-7B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-7B-Q4_K_M.gguf",
    "intl2": ""
  }
]

export const DEFAULT_DECISION_MODELS: unknown[] = [
  {
    "id": "kev-0.8b-q8",
    "kind": "llm",
    "role": "decision",
    "api": "systemone",
    "paramsB": 0.8,
    "quantization": "Q8_0",
    "contextTokens": 8192,
    "toolCalling": false,
    "structuredOutput": true,
    "license": "Apache-2.0",
    "installable": true,
    "note": "Light decision model: 0.76 GB of weights, resident on CPU-only machines; same /v1/systemone protocol as Kev-4B.",
    "digests": {
      "Kev-0.8B-Q8_0.gguf": "27278f34eb3273bceea4c053dc50dd61a5161da21a718c4aacdf8fd5830771d0"
    },
    "name": "Kev-0.8B（决策，Q8_0）",
    "sizeGB": 0.76,
    "description": "0.8B · Q8_0 · Apache-2.0",
    "cn1": "https://www.modelscope.cn/api/v1/models/ggml-org/Kev-0.8B-GGUF/repo?Revision=master&FilePath=Kev-0.8B-Q8_0.gguf",
    "cn2": "https://hf-mirror.com/ggml-org/Kev-0.8B-GGUF/resolve/main/Kev-0.8B-Q8_0.gguf",
    "intl1": "https://huggingface.co/ggml-org/Kev-0.8B-GGUF/resolve/main/Kev-0.8B-Q8_0.gguf",
    "intl2": ""
  },
  {
    "id": "kev-4b-q4km",
    "kind": "llm",
    "role": "decision",
    "api": "systemone",
    "paramsB": 4,
    "quantization": "Q4_K_M",
    "contextTokens": 8192,
    "toolCalling": false,
    "structuredOutput": true,
    "license": "Apache-2.0",
    "installable": true,
    "note": "TypeSafe decision model: answers typed questions with probabilities via /v1/systemone (no chat).",
    "digests": {
      "Kev-4B-Q4_K_M.gguf": "33ae6b18926502b2209a1bf7d3b61a350d65938441515c686bb87d226a19eff9"
    },
    "name": "Kev-4B（决策，Q4_K_M）",
    "sizeGB": 2.83,
    "description": "4B · Q4_K_M · Apache-2.0",
    "cn1": "https://www.modelscope.cn/api/v1/models/ggml-org/Kev-4B-GGUF/repo?Revision=master&FilePath=Kev-4B-Q4_K_M.gguf",
    "cn2": "https://hf-mirror.com/ggml-org/Kev-4B-GGUF/resolve/main/Kev-4B-Q4_K_M.gguf",
    "intl1": "https://huggingface.co/ggml-org/Kev-4B-GGUF/resolve/main/Kev-4B-Q4_K_M.gguf",
    "intl2": ""
  }
]

export const DEFAULT_VOICE_MODELS: unknown[] = [
  {
    "id": "paraformer-stream-zh-en",
    "languages": [
      "zh",
      "en"
    ],
    "streaming": true,
    "role": "asr",
    "family": "streaming-paraformer",
    "runtime": "builtin",
    "source": {
      "kind": "archive",
      "release": "asr-models",
      "archive": "sherpa-onnx-streaming-paraformer-bilingual-zh-en.tar.bz2"
    },
    "archiveBytes": 998800000,
    "mirror": {
      "kind": "modelscope",
      "repo": "pengzhendong/sherpa-onnx-streaming-paraformer-bilingual-zh-en",
      "files": [
        {
          "path": "encoder.int8.onnx",
          "sizeBytes": 165462184
        },
        {
          "path": "decoder.int8.onnx",
          "sizeBytes": 71664561
        },
        {
          "path": "tokens.txt",
          "sizeBytes": 75756
        }
      ]
    },
    "name": "Paraformer streaming zh+en",
    "sizeGB": 0.93,
    "description": "zh · en · streaming",
    "cn1": "https://gh-proxy.com/https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-paraformer-bilingual-zh-en.tar.bz2",
    "cn2": "",
    "intl1": "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-paraformer-bilingual-zh-en.tar.bz2",
    "intl2": ""
  },
  {
    "id": "paraformer-stream-zh-yue-en",
    "languages": [
      "zh",
      "yue",
      "en"
    ],
    "streaming": true,
    "role": "asr",
    "family": "streaming-paraformer",
    "runtime": "builtin",
    "source": {
      "kind": "archive",
      "release": "asr-models",
      "archive": "sherpa-onnx-streaming-paraformer-trilingual-zh-cantonese-en.tar.bz2"
    },
    "archiveBytes": 999100000,
    "name": "Paraformer streaming zh+yue+en",
    "sizeGB": 0.93,
    "description": "zh · yue · en · streaming",
    "cn1": "https://gh-proxy.com/https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-paraformer-trilingual-zh-cantonese-en.tar.bz2",
    "cn2": "",
    "intl1": "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-paraformer-trilingual-zh-cantonese-en.tar.bz2",
    "intl2": ""
  },
  {
    "id": "zipformer-stream-zh-14m",
    "languages": [
      "zh"
    ],
    "streaming": true,
    "role": "asr",
    "family": "streaming-transducer",
    "runtime": "builtin",
    "source": {
      "kind": "archive",
      "release": "asr-models",
      "archive": "sherpa-onnx-streaming-zipformer-zh-14M-2023-02-23.tar.bz2"
    },
    "archiveBytes": null,
    "name": "Zipformer streaming zh 14M",
    "sizeGB": 0.06,
    "description": "zh · streaming",
    "cn1": "https://gh-proxy.com/https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-zipformer-zh-14M-2023-02-23.tar.bz2",
    "cn2": "",
    "intl1": "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-zipformer-zh-14M-2023-02-23.tar.bz2",
    "intl2": ""
  },
  {
    "id": "paraformer-zh-offline",
    "languages": [
      "zh",
      "en"
    ],
    "streaming": false,
    "role": "asr",
    "family": "offline-paraformer",
    "runtime": "builtin",
    "source": {
      "kind": "archive",
      "release": "asr-models",
      "archive": "sherpa-onnx-paraformer-zh-2024-03-09.tar.bz2"
    },
    "archiveBytes": null,
    "mirror": {
      "kind": "modelscope",
      "repo": "pengzhendong/sherpa-onnx-paraformer-zh",
      "files": [
        {
          "path": "model.int8.onnx",
          "sizeBytes": 227343000
        },
        {
          "path": "tokens.txt",
          "sizeBytes": 75756
        }
      ]
    },
    "name": "Paraformer offline zh+en",
    "sizeGB": 0.95,
    "description": "zh · en",
    "cn1": "https://gh-proxy.com/https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-paraformer-zh-2024-03-09.tar.bz2",
    "cn2": "",
    "intl1": "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-paraformer-zh-2024-03-09.tar.bz2",
    "intl2": ""
  }
]

export const DEFAULT_IMAGE_MODELS: unknown[] = [
  {
    "id": "sd15-q4",
    "name": "Stable Diffusion 1.5（Q4，1.5 GB）",
    "sizeGB": 1.46,
    "description": "通用轻量模型，CPU 也能跑但较慢；建议 6 GB 以上显存",
    "files": [
      {
        "path": "stable-diffusion-v1-5-pruned-emaonly-Q4_0.gguf",
        "sizeBytes": 1566768416,
        "sha256": "b8944e9fe0b69b36ae1b5bb0185b3a7b8ef14347fe0fa9af6c64c4829022261f",
        "role": "model",
        "cn1": "https://www.modelscope.cn/api/v1/models/second-state/stable-diffusion-v1-5-GGUF/repo?Revision=master&FilePath=stable-diffusion-v1-5-pruned-emaonly-Q4_0.gguf",
        "cn2": "https://hf-mirror.com/second-state/stable-diffusion-v1-5-GGUF/resolve/main/stable-diffusion-v1-5-pruned-emaonly-Q4_0.gguf",
        "intl1": "https://huggingface.co/second-state/stable-diffusion-v1-5-GGUF/resolve/main/stable-diffusion-v1-5-pruned-emaonly-Q4_0.gguf",
        "intl2": ""
      }
    ]
  },
  {
    "id": "sd-turbo-q8",
    "name": "SD-Turbo（Q8，1.9 GB）",
    "sizeGB": 1.88,
    "description": "4 步快速出图，适合 6–8 GB 显存",
    "files": [
      {
        "path": "sd_turbo-f16-q8_0.gguf",
        "sizeBytes": 2023745376,
        "sha256": "d50be7655f0a554cf8041c145d88b210bd5f3c545423119dee62ae08cae51580",
        "role": "model",
        "cn1": "",
        "cn2": "https://hf-mirror.com/Green-Sky/SD-Turbo-GGUF/resolve/main/sd_turbo-f16-q8_0.gguf",
        "intl1": "https://huggingface.co/Green-Sky/SD-Turbo-GGUF/resolve/main/sd_turbo-f16-q8_0.gguf",
        "intl2": ""
      }
    ]
  },
  {
    "id": "sdxl-turbo-q8",
    "name": "SDXL-Turbo（Q8，3.9 GB）",
    "sizeGB": 3.82,
    "description": "更高分辨率（1024），建议 8–12 GB 显存",
    "files": [
      {
        "path": "sd_xl_turbo_1.0.q8_0.gguf",
        "sizeBytes": 4098988672,
        "sha256": "f5659e6cdad699b1432870cc9fe811359e45c8a331687be505d0ba05c8364720",
        "role": "model",
        "cn1": "",
        "cn2": "https://hf-mirror.com/OlegSkutte/sdxl-turbo-GGUF/resolve/main/sd_xl_turbo_1.0.q8_0.gguf",
        "intl1": "https://huggingface.co/OlegSkutte/sdxl-turbo-GGUF/resolve/main/sd_xl_turbo_1.0.q8_0.gguf",
        "intl2": ""
      }
    ]
  },
  {
    "id": "qwen-image-2.1-q4",
    "name": "Qwen-Image 2.1（Q4，约 9 GB）",
    "sizeGB": 9.22,
    "description": "中文文字与排版最强；需 12 GB 以上显存",
    "files": [
      {
        "path": "qwen_image_2.1-Q4_K.gguf",
        "sizeBytes": 4197494816,
        "sha256": "29f9c83c249ff0292fb2943fceddfa2319b446601866c82a4f8be062abea72c2",
        "role": "diffusion",
        "cn1": "https://www.modelscope.cn/api/v1/models/leejet/Qwen-Image-2.1-GGUF/repo?Revision=master&FilePath=qwen_image_2.1-Q4_K.gguf",
        "cn2": "https://hf-mirror.com/leejet/Qwen-Image-2.1-GGUF/resolve/main/qwen_image_2.1-Q4_K.gguf",
        "intl1": "https://huggingface.co/leejet/Qwen-Image-2.1-GGUF/resolve/main/qwen_image_2.1-Q4_K.gguf",
        "intl2": ""
      },
      {
        "path": "Qwen3VL-8B-Instruct-Q4_K_M.gguf",
        "sizeBytes": 5027784800,
        "sha256": "67d1659bfe71b89d50b45a4ad1a9e5b997e5bb16ce5da66a6a6167abd569e9e2",
        "role": "llm",
        "cn1": "https://www.modelscope.cn/api/v1/models/Qwen/Qwen3-VL-8B-Instruct-GGUF/repo?Revision=master&FilePath=Qwen3VL-8B-Instruct-Q4_K_M.gguf",
        "cn2": "https://hf-mirror.com/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/main/Qwen3VL-8B-Instruct-Q4_K_M.gguf",
        "intl1": "https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/main/Qwen3VL-8B-Instruct-Q4_K_M.gguf",
        "intl2": ""
      },
      {
        "path": "qwen_image_2.1_vae_bf16.safetensors",
        "sizeBytes": 675509688,
        "sha256": "bb21f7473051e1ac368515dd3f2e15cd44d7a11748ee8823e1ddca3e4876b7c9",
        "role": "vae",
        "cn1": "https://www.modelscope.cn/api/v1/models/Comfy-Org/Qwen-Image-2.1/repo?Revision=master&FilePath=vae%2Fqwen_image_2.1_vae_bf16.safetensors",
        "cn2": "https://hf-mirror.com/Comfy-Org/Qwen-Image-2.1/resolve/main/vae/qwen_image_2.1_vae_bf16.safetensors",
        "intl1": "https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/vae/qwen_image_2.1_vae_bf16.safetensors",
        "intl2": ""
      }
    ]
  },
  {
    "id": "flux3-klein-q4",
    "name": "FLUX.3 Klein（Q4，约 6.0 GB）",
    "sizeGB": 5.91,
    "description": "性价比最好：16 步出图，8–12 GB 显存起",
    "files": [
      {
        "path": "flux3-image-klein-Q4_K.gguf",
        "sizeBytes": 3514023104,
        "sha256": "19ddbfbed61da4bb16ebf169aaf48e9e5db43aba557be1ee537e9f00f586092e",
        "role": "diffusion",
        "cn1": "https://www.modelscope.cn/api/v1/models/leejet/flux-3-image-klein-GGUF/repo?Revision=master&FilePath=flux3-image-klein-Q4_K.gguf",
        "cn2": "https://hf-mirror.com/leejet/flux-3-image-klein-GGUF/resolve/main/flux3-image-klein-Q4_K.gguf",
        "intl1": "https://huggingface.co/leejet/flux-3-image-klein-GGUF/resolve/main/flux3-image-klein-Q4_K.gguf",
        "intl2": ""
      },
      {
        "path": "Qwen3VL-4B-Instruct-Q4_K_M.gguf",
        "sizeBytes": 2497281664,
        "sha256": "66358cb18bb6b3b1b6675aa412c7a88ef01d228f481184d13668e5201c730a0a",
        "role": "llm",
        "cn1": "https://www.modelscope.cn/api/v1/models/Qwen/Qwen3-VL-4B-Instruct-GGUF/repo?Revision=master&FilePath=Qwen3VL-4B-Instruct-Q4_K_M.gguf",
        "cn2": "https://hf-mirror.com/Qwen/Qwen3-VL-4B-Instruct-GGUF/resolve/main/Qwen3VL-4B-Instruct-Q4_K_M.gguf",
        "intl1": "https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct-GGUF/resolve/main/Qwen3VL-4B-Instruct-Q4_K_M.gguf",
        "intl2": ""
      },
      {
        "path": "ae.safetensors",
        "sizeBytes": 336211292,
        "sha256": "868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3",
        "role": "vae",
        "cn1": "https://www.modelscope.cn/api/v1/models/black-forest-labs/FLUX.2-dev/repo?Revision=master&FilePath=ae.safetensors",
        "cn2": "https://hf-mirror.com/black-forest-labs/FLUX.2-dev/resolve/main/ae.safetensors",
        "intl1": "https://huggingface.co/black-forest-labs/FLUX.2-dev/resolve/main/ae.safetensors",
        "intl2": ""
      }
    ]
  },
  {
    "id": "krea2-turbo-q4",
    "name": "Krea2 Turbo（Q4，约 9.3 GB）",
    "sizeGB": 9.28,
    "description": "审美优先，8 步无 CFG；12 GB 以上显存",
    "files": [
      {
        "path": "Krea-2-Turbo-Q4_K_M.gguf",
        "sizeBytes": 7216993376,
        "sha256": "273a98be1afe317bc7228403b6434647eaf866cebe6aff1980c401b950473807",
        "role": "diffusion",
        "cn1": "https://www.modelscope.cn/api/v1/models/realrebelai/KREA-2_GGUFs/repo?Revision=master&FilePath=TURBO%2FKrea-2-Turbo-Q4_K_M.gguf",
        "cn2": "https://hf-mirror.com/realrebelai/KREA-2_GGUFs/resolve/main/TURBO/Krea-2-Turbo-Q4_K_M.gguf",
        "intl1": "https://huggingface.co/realrebelai/KREA-2_GGUFs/resolve/main/TURBO/Krea-2-Turbo-Q4_K_M.gguf",
        "intl2": ""
      },
      {
        "path": "Qwen3VL-4B-Instruct-Q4_K_M.gguf",
        "sizeBytes": 2497281664,
        "sha256": "66358cb18bb6b3b1b6675aa412c7a88ef01d228f481184d13668e5201c730a0a",
        "role": "llm",
        "cn1": "https://www.modelscope.cn/api/v1/models/Qwen/Qwen3-VL-4B-Instruct-GGUF/repo?Revision=master&FilePath=Qwen3VL-4B-Instruct-Q4_K_M.gguf",
        "cn2": "https://hf-mirror.com/Qwen/Qwen3-VL-4B-Instruct-GGUF/resolve/main/Qwen3VL-4B-Instruct-Q4_K_M.gguf",
        "intl1": "https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct-GGUF/resolve/main/Qwen3VL-4B-Instruct-Q4_K_M.gguf",
        "intl2": ""
      },
      {
        "path": "wan_2.1_vae.safetensors",
        "sizeBytes": 253815318,
        "sha256": "2fc39d31359a4b0a64f55876d8ff7fa8d780956ae2cb13463b0223e15148976b",
        "role": "vae",
        "cn1": "https://www.modelscope.cn/api/v1/models/Comfy-Org/Wan_2.1_ComfyUI_repackaged/repo?Revision=master&FilePath=split_files%2Fvae%2Fwan_2.1_vae.safetensors",
        "cn2": "https://hf-mirror.com/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/main/split_files/vae/wan_2.1_vae.safetensors",
        "intl1": "https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/main/split_files/vae/wan_2.1_vae.safetensors",
        "intl2": ""
      }
    ]
  }
]
