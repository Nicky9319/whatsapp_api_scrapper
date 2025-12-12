import asyncio
import websockets
import json

class WhatsAppClient:
    def __init__(self, url="ws://localhost:8080"):
        self.url = url
        self.ws = None

    async def connect(self):
        self.ws = await websockets.connect(self.url)
        print("✅ Connected to backend")

    async def _send(self, action, params=None):
        if params is None:
            params = []
        await self.ws.send(json.dumps({"action": action, "params": params}))
        resp = await self.ws.recv()
        return json.loads(resp)

    # --- High-level RPC wrappers ---

    async def find_group_by_name(self, name: str):
        return await self._send("find_group_by_name", [name])

    async def open_chat(self, jid: str):
        return await self._send("open_chat", [jid])

    async def send_message(self, jid: str, text: str):
        return await self._send("send_message", [jid, text])

    async def read_messages(self, jid: str, count: int = 10):
        return await self._send("read_messages", [jid, count])

    async def download_media(self, msg_id: str):
        return await self._send("download_media", [msg_id])

    async def forward(self, jid: str, msg_id: str):
        return await self._send("forward_message", [jid, msg_id])

    async def reply(self, jid: str, msg_id: str, text: str):
        return await self._send("reply_message", [jid, msg_id, text])

    async def react(self, jid: str, msg_id: str, emoji: str = "👍"):
        return await self._send("react_message", [jid, msg_id, emoji])

    async def delete(self, jid: str, msg_id: str):
        return await self._send("delete_message", [jid, msg_id])

    async def pin_chat(self, jid: str):
        return await self._send("pin_chat", [jid])

    async def archive_chat(self, jid: str):
        return await self._send("archive_chat", [jid])

    async def create_group(self, name: str, participants: list):
        return await self._send("create_group", [name, participants])

async def main():
    client = WhatsAppClient()
    await client.connect()

    chat_jid = "911234567890@s.whatsapp.net"  #123456789 is the phone number of person, use find_group_by_name("College Group") for jid of group
    resp = await client.open_chat(chat_jid)
    print("Open chat:", resp)

    # resp = await client.read_messages(chat_jid)
    # print("Send message:", resp)
    resp = await client.archive_chat(chat_jid)
    print("Send message:", resp)


if __name__ == "__main__":
    asyncio.run(main())