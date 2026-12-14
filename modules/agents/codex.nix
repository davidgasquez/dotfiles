{ llmAgents, ... }:

{
  programs.codex = {
    enable = true;
    package = llmAgents.codex;
    mutableSettings = true;
    settings = {
      model = "gpt-6.3-astra";
      model_reasoning_effort = "high";
      service_tier = "priority";
      sandbox_mode = "danger-full-access";
      approval_policy = "never";
      web_search = "live";
      apps = {
        connector_openai_hotline.enabled = false;
        connector_openai_safety_settings.enabled = false;
        connector_openai_chatgpt_pets.enabled = false;
      };
    };
  };
}
