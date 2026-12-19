#!/usr/bin/env bash
# Turn film.py's take into the website's files:  docs/demo-video/encode.sh TAKE_DIR
# START is cut off the front. VOICE is where voice.wav begins in the cut film; if a new take
# moves it, change demo.vtt and the times in site/main.js by the same amount.
# GStreamer records blue 2 steps too low, hence the lutyuv.
set -euo pipefail
take=$(realpath "$1"); cd "$(dirname "$0")"; out=../../site/media; mkdir -p "$out"
START=1.721 VOICE=2033

# The kept parts, in seconds after START, and how fast each plays. Left out: the few seconds the
# app spends writing, and pauses where nothing moves.
PARTS=("0 12.2 1" "12.8 13 1" "13 14.2 1.6" "16.9 17.6 1" "18.95 20.9 1" "21.35 23.8 1")
LENGTH=18.2
graph="[0:v]fps=30,lutyuv=u=val+2,split=${#PARTS[@]}" joined=""
for i in "${!PARTS[@]}"; do graph+="[s$i]"; done
for i in "${!PARTS[@]}"; do
  read -r from to speed <<< "${PARTS[$i]}"
  graph+=";[s$i]trim=$from:$to,setpts=(PTS-STARTPTS)/$speed[p$i]"; joined+="[p$i]"
done
graph+=";${joined}concat=n=${#PARTS[@]}:v=1:a=0"

cut() { # name, extra video filters
  ffmpeg -v error -y -ss $START -i "$take/raw.mkv" -i voice.wav \
    -filter_complex "$graph${2},fps=30,format=yuv420p[v];[1:a]adelay=$VOICE,apad=whole_dur=$LENGTH[a]" -map '[v]' -map '[a]' \
    -c:v libx264 -preset veryslow -tune animation -crf 23 -profile:v high -c:a aac -b:a 96k -t $LENGTH \
    -movflags +faststart -map_metadata -1 "$out/$1.mp4"
}
cp demo.vtt "$out/"
cut demo '' &
# Phones get a closer view: the shop first, then across to the chat once recording stops.
cut demo-phone ",crop=1016:900:'min(584,max(0,584*(1-cos(PI*min(1,max(0,t-12.5))))/2))':0" &
wait

still() { ffmpeg -v error -y -i "$1" -vf "$2" -frames:v 1 -c:v libwebp -quality "${4:-88}" "$out/$3.webp"; }
still "$take/recording.png" 'null' poster 82
still "$take/recording.png" 'crop=418:34:590:40' bar 95
still "$take/menu.png" 'crop=414:158:1180:38' menu 95
still "$take/bundle/contact-sheet.png" 'null' pictures 88
for n in 1 2 3; do still "$take/bundle/frames/frame-0$n.png" 'null' "mark-$n"; done
