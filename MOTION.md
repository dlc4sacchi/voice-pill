# Voice Pill · GNOME 51
The pill appears 40 logical pixels above the work area's bottom edge on the monitor where dictation starts. The 40 px capsule resizes around its fixed center. Symmetrical end padding and a 9 px icon gap carry across states. The foreground application keeps keyboard focus.

| State | Visual and transition | Ends when |
| --- | --- | --- |
| Idle | Hidden, no animation, timer or audio stream | Shortcut |
| Starting | Microphone, “Opening mic”; 160 ms fade and 5 px rise | First audio frame, cancellation or error |
| Listening | Coral microphone and nine audio bars. Recent loudness travels left at each sample. Silence settles to nine dots. | Stop, cancel or capture failure |
| Transcribing | Wave gives way to an ellipsis and “Transcribing”; stays visible through network waits | Result, cancel, timeout or error |
| Cleaning up | Pencil and “Cleaning up” while OpenRouter edits the transcript | Cleaned result, raw transcript fallback after six seconds, or cancellation |
| Text delivered | Check and “Paste sent” after sending paste; “Copied” when the app or focus changes | 1.2 s then fade |
| Cancelled | Close mark and “Cancelled”; no transcript delivered | 1.2 s then fade |
| Empty audio | Microphone and “No speech heard” | 2.5 s then fade |
| Microphone, auth, connectivity, service errors | Actionable single-line label and symbolic icon | 3 s or new session |
| Lock / disable | Immediately hide and abort current operation | Unlock / enable |

Width changes ease out over 180 ms. The old row fades over 75 ms and the new row starts fading in after 30 ms. Exit fades over 140 ms. Reduced motion keeps a static microphone during capture and uses instant state changes. A new session interrupts a pending dismissal. Monitor removal relocates the pill. No recurring animation in idle or processing.
