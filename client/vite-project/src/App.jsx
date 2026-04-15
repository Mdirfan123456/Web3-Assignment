import { useEffect, useRef, useState } from "react";
import io from "socket.io-client";
import ReactPlayer from "react-player";
import "./App.css";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:5001";
const socket = io(API_BASE_URL);
const VIDEO_CONTROL_ROLES = new Set(["host", "moderator"]);
const MANAGED_ROLES = ["moderator", "participant", "viewer"];
const QUICK_REACTIONS = ["🔥", "👏", "😂", "😍", "😮"];

function App() {
  const [roomId, setRoomId] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [authToken, setAuthToken] = useState("");
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [joined, setJoined] = useState(false);
  const [videoUrl, setVideoUrl] = useState(
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
  );
  const [newVideoUrl, setNewVideoUrl] = useState("");
  const [playing, setPlaying] = useState(false);
  const [participants, setParticipants] = useState([]);
  const [myRole, setMyRole] = useState("participant");
  const [message, setMessage] = useState("");
  const [chatText, setChatText] = useState("");
  const [chatMessages, setChatMessages] = useState([]);
  const [reactions, setReactions] = useState([]);
  const [floatingReactions, setFloatingReactions] = useState([]);
  const [toast, setToast] = useState("");

  const playerRef = useRef(null);
  const lastEmitRef = useRef(0);
  const suppressEmitRef = useRef(false);

  const canControlPlayback = VIDEO_CONTROL_ROLES.has(myRole);
  const isHost = myRole === "host";
  const myParticipant = participants.find((user) => user.id === socket.id);

  const updateParticipants = (list) => {
    setParticipants(list);
    const me = list.find((user) => user.id === socket.id);
    if (me) setMyRole(me.role);
  };

  const showToast = (text) => {
    setToast(text);
    setTimeout(() => setToast(""), 2000);
  };

  useEffect(() => {
    const savedToken = localStorage.getItem("watchparty_token");
    // console.log("key",savedToken);
    
    if (!savedToken) return;

    fetch(`${API_BASE_URL}/auth/me`, {
      headers: {
        Authorization: `Bearer ${savedToken}`,
      },
    })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || "Session expired.");
        setAuthToken(savedToken);
        setUsername(body.user.username);
        setIsAuthenticated(true);
        showToast("Session restored.");
      })
      .catch(() => {
        localStorage.removeItem("watchparty_token");
      });
  }, []);

  useEffect(() => {
    const handleParticipantsEvent = (payload) => {
      const list = Array.isArray(payload) ? payload : payload?.participants || [];
      updateParticipants(list);
    };

    socket.on("user_joined", handleParticipantsEvent);
    socket.on("user_left", handleParticipantsEvent);
    socket.on("role_assigned", handleParticipantsEvent);
    socket.on("participant_removed", handleParticipantsEvent);
    socket.on("host_transferred", handleParticipantsEvent);

    socket.on("sync_state", (state) => {
      setVideoUrl(state.videoUrl);
      setPlaying(state.playing);
      setNewVideoUrl(state.videoUrl);
      if (playerRef.current && typeof state.currentTime === "number") {
        suppressEmitRef.current = true;
        playerRef.current.seekTo(state.currentTime, "seconds");
        setTimeout(() => {
          suppressEmitRef.current = false;
        }, 300);
      }
    });

    socket.on("play", () => {
      suppressEmitRef.current = true;
      setPlaying(true);
      setTimeout(() => {
        suppressEmitRef.current = false;
      }, 300);
    });

    socket.on("pause", () => {
      suppressEmitRef.current = true;
      setPlaying(false);
      setTimeout(() => {
        suppressEmitRef.current = false;
      }, 300);
    });

    socket.on("seek", (time) => {
      if (!playerRef.current) return;
      suppressEmitRef.current = true;
      playerRef.current.seekTo(time, "seconds");
      setTimeout(() => {
        suppressEmitRef.current = false;
      }, 300);
    });

    socket.on("change_video", (url) => {
      suppressEmitRef.current = true;
      setVideoUrl(url);
      setNewVideoUrl(url);
      setPlaying(false);
      setTimeout(() => {
        suppressEmitRef.current = false;
      }, 300);
    });

    socket.on("chat_message", (payload) => {
      setChatMessages((prev) => [...prev, payload].slice(-100));
    });

    socket.on("reaction", (payload) => {
      setReactions((prev) => [...prev, payload].slice(-30));
      const floating = {
        id: `${payload.ts}-${Math.random()}`,
        emoji: payload.emoji,
        left: `${20 + Math.random() * 60}%`,
      };
      setFloatingReactions((prev) => [...prev, floating]);
      setTimeout(() => {
        setFloatingReactions((prev) =>
          prev.filter((item) => item.id !== floating.id)
        );
      }, 1600);
    });

    socket.on("permission_error", ({ message: errorMessage }) => {
      setMessage(errorMessage || "Action not allowed.");
      showToast(errorMessage || "Action not allowed.");
    });

    socket.on("kicked", ({ roomId: kickedRoom }) => {
      setJoined(false);
      setParticipants([]);
      setMyRole("participant");
      setMessage(`You were removed from room ${kickedRoom}.`);
    });

    return () => {
      socket.off("user_joined");
      socket.off("user_left");
      socket.off("role_assigned");
      socket.off("participant_removed");
      socket.off("host_transferred");
      socket.off("sync_state");
      socket.off("play");
      socket.off("pause");
      socket.off("seek");
      socket.off("change_video");
      socket.off("chat_message");
      socket.off("reaction");
      socket.off("permission_error");
      socket.off("kicked");
    };
  }, []);

  const joinRoom = () => {
    if (!isAuthenticated) {
      setMessage("Please login before joining a room.");
      return;
    }

    if (!roomId.trim()) {
      setMessage("Room ID is required.");
      return;
    }
    setMessage("");
    setChatMessages([]);
    setReactions([]);

    socket.emit("join_room", {
      roomId: roomId.trim(),
      username: username.trim(),
      token: authToken,
    });
    setJoined(true);
    showToast("Joined room successfully.");
  };

  const registerUser = () => {
    if (!username.trim() || !password) {
      setMessage("Username and password are required.");
      return;
    }

    fetch(`${API_BASE_URL}/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: username.trim(),
        password,
      }),
    })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || "Registration failed.");
        showToast("Registered successfully. Please login.");
        setMessage("Registration successful. Now login.");
      })
      .catch((error) => {
        setMessage(error.message);
      });
  };

  const loginUser = () => {
    if (!username.trim() || !password) {
      setMessage("Username and password are required.");
      return;
    }

    fetch(`${API_BASE_URL}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: username.trim(),
        password,
      }),
    })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || "Login failed.");
        setAuthToken(body.token);
        localStorage.setItem("watchparty_token", body.token);
        setIsAuthenticated(true);
        setPassword("");
        setMessage("");
        showToast("Login successful.");
      })
      .catch((error) => {
        setMessage(error.message);
      });
  };

  const handlePlay = () => {
    if (!canControlPlayback || suppressEmitRef.current) return;
    socket.emit("play", { roomId });
  };

  const handlePause = () => {
    if (!canControlPlayback || suppressEmitRef.current) return;
    socket.emit("pause", { roomId });
  };

  const handleProgress = (state) => {
    if (!canControlPlayback || suppressEmitRef.current) return;
    const now = Date.now();
    if (now - lastEmitRef.current < 1000) return;
    lastEmitRef.current = now;
    socket.emit("seek", {
      roomId,
      time: state.playedSeconds,
    });
  };

  const changeVideo = (event) => {
    event.preventDefault();
    if (!canControlPlayback || !newVideoUrl.trim()) return;
    socket.emit("change_video", { roomId, videoUrl: newVideoUrl.trim() });
  };

  const assignRole = (userId, role) => {
    socket.emit("assign_role", { roomId, userId, role });
  };

  const removeParticipant = (userId) => {
    socket.emit("remove_participant", { roomId, userId });
  };

  const transferHost = (userId) => {
    socket.emit("transfer_host", { roomId, userId });
  };

  const getRoleButtonLabel = (role) => {
    if (role === "moderator") return "Make Moderator";
    if (role === "participant") return "Make Participant";
    return "Make Viewer";
  };

  const sendChatMessage = (event) => {
    event.preventDefault();
    if (!chatText.trim()) return;
    socket.emit("chat_message", { roomId, text: chatText.trim() });
    setChatText("");
    showToast("Message sent.");
  };

  const sendReaction = (emoji) => {
    socket.emit("reaction", { roomId, emoji });
    showToast(`Reaction sent ${emoji}`);
  };

  const copyInviteLink = async () => {
    const inviteLink = `${window.location.origin}/?room=${encodeURIComponent(roomId)}`;
    try {
      await navigator.clipboard.writeText(inviteLink);
      showToast("Invite link copied.");
    } catch {
      showToast("Unable to copy link.");
    }
  };

  const logoutUser = () => {
    localStorage.removeItem("watchparty_token");
    setAuthToken("");
    setIsAuthenticated(false);
    setJoined(false);
    setParticipants([]);
    setMyRole("participant");
    setMessage("Logged out successfully.");
    showToast("Logged out.");
  };

  if (!joined) {
    return (
      <div className="join-page">
        <div className="marquee-wrap">
          <marquee behavior="scroll" direction="left" scrollamount="7">
            Web3task Pvt. Ltd. - YouTube Watch Party Assignment Project - Real-time Collaboration Platform - by Md irfan
          </marquee>
        </div>
        <div className="join-card">
          <p className="company-badge">Web3task Pvt. Ltd.</p>
          <h1>YouTube Watch Party</h1>
          <p>Real-time sync with roles, chat and reactions.</p>
          {message ? <p className="status-text">{message}</p> : null}
          <input
            placeholder="Enter Username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
          />
          <input
            type="password"
            placeholder="Enter Password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          <div className="auth-actions">
            <button onClick={registerUser}>Register</button>
            <button onClick={loginUser}>Login</button>
          </div>
          <p className="meta-line">
            {isAuthenticated ? "Logged in. You can join room now." : "Login required to join."}
          </p>
          <input
            placeholder="Enter Room ID"
            value={roomId}
            onChange={(event) => setRoomId(event.target.value)}
            disabled={!isAuthenticated}
          />
          <button onClick={joinRoom} disabled={!isAuthenticated}>
            Join Room
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <div className="marquee-wrap">
        <marquee behavior="scroll" direction="left" scrollamount="7">
          Web3task Pvt. Ltd. - YouTube Watch Party Assignment Project - Real-time Collaboration Platform - by Md irfan
        </marquee>
      </div>
      <div className="brand-header">
        <p className="company-badge">Web3task Pvt. Ltd.</p>
      </div>
      <div className="top-bar">
        <div>
          <h2>Room: {roomId}</h2>
          <p className="meta-line">
            You: <strong>{myParticipant?.username || username || "Guest"}</strong>{" "}
            <span className={`role-pill role-${myRole}`}>{myRole}</span>
          </p>
        </div>
        <div>
          <p className="meta-line">Participants: {participants.length}</p>
          <button className="invite-btn" onClick={copyInviteLink}>
            Copy Invite Link
          </button>
          <button className="invite-btn danger-btn" onClick={logoutUser}>
            Logout
          </button>
        </div>
      </div>

      {message ? <p className="status-text">{message}</p> : null}
      {toast ? <div className="toast">{toast}</div> : null}

      <form onSubmit={changeVideo} className="video-form">
        <input
          value={newVideoUrl}
          onChange={(event) => setNewVideoUrl(event.target.value)}
          placeholder="Paste YouTube URL"
          disabled={!canControlPlayback}
        />
        <button type="submit" disabled={!canControlPlayback}>
          Change Video
        </button>
      </form>

      <div className="player-wrapper">
        <ReactPlayer
          ref={playerRef}
          src={videoUrl}
          playing={playing}
          controls={canControlPlayback}
          muted={true}
          width="100%"
          height="100%"
          onPlay={handlePlay}
          onPause={handlePause}
          onProgress={handleProgress}
          config={{
            youtube: {
              playerVars: { autoplay: 1 },
            },
          }}
        />
        <div className="floating-reactions">
          {floatingReactions.map((item) => (
            <span
              key={item.id}
              className="floating-emoji"
              style={{ left: item.left }}
            >
              {item.emoji}
            </span>
          ))}
        </div>
      </div>

      <div className="content-grid">
        <div>
          <h3>Participants</h3>
          <div className="participants-grid">
            {participants.map((participant) => {
              const isSelf = participant.id === socket.id;

              return (
                <div
                  key={participant.id}
                  className={`participant-card ${isSelf ? "self" : ""}`}
                >
                  <div className="participant-head">
                    <strong>{participant.username}</strong>
                    {isSelf ? <span className="you-tag">You</span> : null}
                  </div>
                  <span className={`role-pill role-${participant.role}`}>
                    {participant.role}
                  </span>

                  {isHost && !isSelf ? (
                    <div className="actions-row">
                      {MANAGED_ROLES.map((role) => (
                        <button key={role} onClick={() => assignRole(participant.id, role)}>
                          {getRoleButtonLabel(role)}
                        </button>
                      ))}
                      <button onClick={() => transferHost(participant.id)}>
                        Transfer Host
                      </button>
                      <button
                        className="danger"
                        onClick={() => removeParticipant(participant.id)}
                      >
                        Remove
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>

        <div>
          <h3>Chat</h3>
          <div className="chat-box">
            {chatMessages.map((item, index) => (
              <p key={`${item.ts}-${index}`} className="chat-line">
                <strong>{item.username}: </strong>
                <span>{item.text}</span>
              </p>
            ))}
          </div>
          <form onSubmit={sendChatMessage} className="chat-form">
            <input
              value={chatText}
              onChange={(event) => setChatText(event.target.value)}
              placeholder="Type message..."
            />
            <button type="submit">Send</button>
          </form>

          <h3>Reactions</h3>
          <div className="reaction-row">
            {QUICK_REACTIONS.map((emoji) => (
              <button key={emoji} onClick={() => sendReaction(emoji)}>
                {emoji}
              </button>
            ))}
          </div>
          <div className="reaction-feed">
            {reactions.map((item, index) => (
              <p key={`${item.ts}-${index}`} className="chat-line">
                <strong>{item.username}</strong> reacted {item.emoji}
              </p>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export default App;
