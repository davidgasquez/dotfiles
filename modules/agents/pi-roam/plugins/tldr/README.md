# Thread TL;DR

Hover over or tap the info icon in the session title bar to see what Pi did and what still needs work. Click the refresh icon to check for new messages. You need permission to send messages.

Open **Plugins** and select **Thread TL;DR** to change the defaults:

- **Summarize after each reply** runs after Pi answers your message in the main conversation. Turn it off to request recaps only when you click the refresh icon.
- **Model** defaults to GPT-6 Luna on OpenAI. If Pi can't find a single account that offers Luna, pick an account and model. Turn on **Use conversation model** to follow the chat model instead.
- **Thinking** defaults to **Off**. If the model requires more thinking, choose a higher level or another model.

Each new recap can cost tokens. Pi sends the selected provider your thread's opening request and recent messages, including progress updates. Pi leaves out tool calls, tool results, private reasoning, and expanded attachments. A recap can miss details.

Pi saves the latest recap with the session. The info icon shows that recap right away without sending a request.
