# Provider terms and what Zorqel does

**Read on 28 December 2026. This is our own reading and not legal advice.** Terms change, and your contract may differ. Read the originals before you rely on this.

## What Zorqel does with model output

1. Shows it to you and stores it in your chat or task, on your device.
2. In Brain, passes the advice of a rescue model to your main model during the same task.
3. After a fix that tests or a build confirmed, asks your **main model** to write a short lesson: the situation, the cause and what worked. Reviewers do not write notes, but their advice may have shaped the fix. Each note lists the models that took part.
4. In a later task of the same project, adds a few fitting notes to the question as background.

## What Zorqel does not do

- It does not train, fine-tune or distil a model. Notes are plain text and never change a model.
- It does not build or export data sets for training.
- It does not share notes between projects or people, or upload them anywhere. They reach a cloud provider only as part of a task in which you use that provider.
- It does not use consumer subscriptions, or sign-ins of other apps. You use your own API key.

## What the terms say

| Provider | Who owns the output | Limits that matter here | Do our notes conflict? |
|---|---|---|---|
| [Google Gemini API](https://ai.google.dev/gemini-api/terms), effective 23 March 2026 | Google claims no ownership | The service may not be used to develop competing models, or to extract or copy its models. Results from Google Search or Maps have their own storage rules | Not that we can see. Nothing is developed or extracted, and Zorqel does not use those searches |
| [Anthropic, commercial terms](https://www.anthropic.com/legal/commercial-terms), effective 17 June 2025, and [usage policy](https://www.anthropic.com/legal/aup), effective 8 December 2026 | You | No competing product or service, no training of AI models on output without permission | Not that we can see. Nothing is trained |
| [OpenAI, services agreement](https://openai.com/policies/services-agreement/), effective 1 January 2026 | You | Output may not be used to develop competing AI models, with narrow exceptions | Not that we can see. Nothing is trained |
| [DeepSeek open platform](https://cdn.deepseek.com/policies/en-US/deepseek-open-platform-terms-of-service.html), effective 29 April 2026 | You | Broad use is allowed, even training other models | No |
| [Mistral, commercial terms](https://legal.mistral.ai/terms/commercial-terms-of-service), effective 25 September 2026 | You | No reverse engineering. Image output may not train competing image products | Not that we can see |
| [OpenRouter](https://openrouter.ai/terms), updated 31 August 2026 | See the terms of each model | No reselling and no competing service. Each model also has its own terms | Depends on the model you choose |
| Your own local model | See its licence | Differs per model | Check the licence |

Except for DeepSeek, these terms do not mention notes at all, so we found no ban but also no written permission. If you need certainty, for example in a company, ask the provider.

## Your part

- **If you take notes or output out of Zorqel and train a model with them, you may break these terms.** Zorqel has no function for that.
- Google asks for its paid plan when an app is offered to users in the EEA, Switzerland or the UK.
- On free plans, a provider may use your content for its own products.
- You can turn notes off in Settings, under Brain, and edit or delete each one.
