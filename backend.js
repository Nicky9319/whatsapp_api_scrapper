import baileys from '@whiskeysockets/baileys';
import fs from 'fs';
import P from 'pino';
import WebSocket, { WebSocketServer } from 'ws';
import qrcode from 'qrcode-terminal';

const {
    makeWASocket,
    useMultiFileAuthState,
    getContentType,
    downloadMediaMessage
} = baileys;

const STATES = {
    LOADING: "loading_screen",
    HOME: "home_page",
    IN_CHAT: "in_chat"
};

let globalState = { state: STATES.LOADING, stateInfo: {} };

function setState(newState, info = {}) {
    globalState.state = newState;
    globalState.stateInfo = info;
    console.log(`📌 State changed to: ${newState}`, info);
}

// simple message cache
const messageCache = new Map();

async function startSock() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');

    const sock = makeWASocket({
        auth: state,
        logger: P({ level: 'info' }),
        getMessage: async (key) => {
            const msg = messageCache.get(key.id);
            return msg?.message || null;
        }
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', ({ qr, connection }) => {
        if (qr) {
            console.log('📱 Scan this QR to connect:');
            qrcode.generate(qr, { small: true });
        }
        if (connection === 'open') {
            console.log('✅ Connected to WhatsApp');
            setState(STATES.HOME);
        }
        if (connection === 'close') {
            console.log('❌ Connection closed. Restarting...');
            setState(STATES.LOADING);
            startSock();
        }
    });

    // cache incoming messages
    sock.ev.on('messages.upsert', ({ messages }) => {
        for (const msg of messages) {
            if (msg.key?.id) {
                messageCache.set(msg.key.id, msg);
            }
        }
    });

    // --- Core helpers ---

    async function findGroupByName(name) {
        const groups = await sock.groupFetchAllParticipating();
        const group = Object.values(groups).find(
            g => g.subject.toLowerCase() === name.toLowerCase()
        );
        if (!group) throw new Error(`Group "${name}" not found`);
        return { result: "success", details: "Group found", jid: group.id, subject: group.subject };
    }

    async function openChat(jid) {
        setState(STATES.IN_CHAT, { chat_identifier: jid });
        return { result: "success", details: `Opened chat ${jid}` };
    }

    async function sendMessageInChat(jid, text) {
        if (globalState.state !== STATES.IN_CHAT) {
            return { result: "failure", details: "Not in a chat" };
        }
        await sock.sendMessage(jid, { text });
        return { result: "success", details: `Message sent to ${jid}` };
    }

    async function readMessagesFromChat(jid, count = 10) {
        if (globalState.state !== STATES.IN_CHAT) {
            return { result: "failure", details: "Not in a chat" };
        }
        const msgs = Array.from(messageCache.values())
            .filter(m => m.key.remoteJid === jid)
            .sort((a, b) => (Number(b.messageTimestamp || 0) - Number(a.messageTimestamp || 0)))
            .slice(0, count);

        const formatted = msgs.map((m, i) => ({
            message: m.message?.conversation || m.message?.extendedTextMessage?.text || "",
            message_type: getContentType(m.message),
            sender: m.key.participant || m.key.remoteJid,
            timestamp: m.messageTimestamp
                ? new Date(Number(m.messageTimestamp) * 1000).toISOString()
                : null,
            status: m.status || "unknown",
            message_index: i,
            key: m.key
        }));

        return { result: "success", details: "Messages retrieved", conversation_history: formatted };
    }

    // --- Fixed Functions (use msgId + cache) ---

    async function downloadMedia(msgId) {
        const orig = messageCache.get(msgId);
        if (!orig) return { result: "failure", details: "Message not found in cache" };

        const buffer = await downloadMediaMessage(
            orig,
            "buffer",
            {},
            { logger: P({ level: 'silent' }), reuploadRequest: sock }
        );
        return { result: "success", details: "Media downloaded", data: buffer.toString("base64") };
    }

    async function forwardMessage(destJid, msgId) {
        const orig = messageCache.get(msgId);
        if (!orig) return { result: "failure", details: "Original message not found" };
        await sock.sendMessage(destJid, { forward: orig });
        return { result: "success", details: "Message forwarded" };
    }

    async function replyMessage(jid, msgId, text) {
        const orig = messageCache.get(msgId);
        if (!orig) return { result: "failure", details: "Original message not found" };
        await sock.sendMessage(jid, { text }, { quoted: orig });
        return { result: "success", details: "Reply sent" };
    }

    async function reactMessage(jid, msgId, emoji) {
        const orig = messageCache.get(msgId);
        if (!orig) return { result: "failure", details: "Original message not found" };
        await sock.sendMessage(jid, {
            react: { text: emoji, key: orig.key }
        });
        return { result: "success", details: `Reacted with ${emoji}` };
    }

    async function starMessage(jid, msgKey) {
        try {
            await sock.chatModify(
                { star: { add: [msgKey] } },  // must be array
                jid
            );
            return { result: "success", details: "Message starred" };
        } catch (err) {
            return { result: "failure", details: err.message };
        }
    }


    async function deleteMessage(jid, msgId) {
        const orig = messageCache.get(msgId);
        if (!orig) return { result: "failure", details: "Message not found" };
        await sock.sendMessage(jid, { delete: orig.key });
        return { result: "success", details: "Message deleted" };
    }

    async function pinChat(jid) {
        await sock.chatModify({ pin: true }, jid);
        return { result: "success", details: "Chat pinned" };
    }

    async function archiveChat(jid) {
        const chatMsgs = Array.from(messageCache.values())
            .filter(m => m.key.remoteJid === jid)
            .sort((a, b) => Number(b.messageTimestamp || 0) - Number(a.messageTimestamp || 0));

        const lastMsg = chatMsgs[0];

        await sock.chatModify(
            { archive: true, lastMessages: lastMsg ? [lastMsg] : [] },
            jid
        );

        return { result: "success", details: "Chat archived" };
    }

    async function createGroup(name, participants) {
        const res = await sock.groupCreate(name, participants);
        return { result: "success", details: "Group created", id: res.id };
    }

    // --- WebSocket RPC server ---
    const wss = new WebSocketServer({ port: 8080 });
    console.log("🌐 WebSocket RPC server running on ws://localhost:8080");

    wss.on("connection", ws => {
        ws.on("message", async msg => {
            try {
                const { action, params } = JSON.parse(msg);
                let result;
                switch (action) {
                    case "open_chat": result = await openChat(...params); break;
                    case "send_message": result = await sendMessageInChat(...params); break;
                    case "read_messages": result = await readMessagesFromChat(...params); break;
                    case "download_media": result = await downloadMedia(...params); break;
                    case "find_group_by_name": result = await findGroupByName(...params); break;
                    case "forward_message": result = await forwardMessage(...params); break;
                    case "reply_message": result = await replyMessage(...params); break;
                    case "react_message": result = await reactMessage(...params); break;
                    case "star_message": result = await starMessage(...params); break;
                    case "pin_chat": result = await pinChat(...params); break;
                    case "archive_chat": result = await archiveChat(...params); break;
                    case "delete_message": result = await deleteMessage(...params); break;
                    case "create_group": result = await createGroup(...params); break;
                    default: result = { result: "failure", details: "Unknown action" };
                }
                ws.send(JSON.stringify(result));
            } catch (err) {
                ws.send(JSON.stringify({ result: "failure", details: err.message }));
            }
        });
    });
}

startSock();
