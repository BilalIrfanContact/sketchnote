#!/usr/bin/env bash
# Turn film.py's take into the website's files:  docs/demo-video/encode.sh TAKE_DIR
# START is cut off the front. VOICE is where voice.wav begins in the cut film; if a new take
# moves it, change demo.vtt and the times in site/main.js by the same amount.
# GStreamer records blue 2 steps too low, hence the lutyuv.
set -euo pipefail
take=$(realpath "$1"); cd "$(dirname "$0")"; out=../../site/media; mkdir -p "$out"
START=1.721 LENGTH=24.6 VOICE=2033

cut() { # name, extra video filters
  ffmpeg -v error -y -ss $START -t $LENGTH -i "$take/raw.mkv" -i voice.wav \
    -filter_complex "[0:v]${2}fps=30,lutyuv=u=val+2,format=yuv420p[v];[1:a]adelay=$VOICE,apad=whole_dur=$LENGTH[a]" -map '[v]' -map '[a]' \
    -c:v libx264 -preset veryslow -tune animation -crf 23 -profile:v high -c:a aac -b:a 96k -t $LENGTH \
    -movflags +faststart -map_metadata -1 "$out/$1.mp4"
}
cp demo.vtt "$out/"
cut demo '' &
# Phones get a closer view: the shop first, then across to the chat once recording stops.
cut demo-phone "crop=1016:900:'min(584,max(0,584*(1-cos(PI*min(1,max(0,t-13.3))))/2))':0," &
wait

still() { ffmpeg -v error -y -i "$1" -vf "$2" -frames:v 1 -c:v libwebp -quality "${4:-88}" "$out/$3.webp"; }
still "$take/recording.png" 'null' poster 82
still "$take/recording.png" 'crop=418:34:590:40' bar 95
still "$take/menu.png" 'crop=414:158:1180:38' menu 95
still "$take/bundle/contact-sheet.png" 'null' pictures 88
for n in 1 2 3; do still "$take/bundle/frames/frame-0$n.png" 'null' "mark-$n"; done
