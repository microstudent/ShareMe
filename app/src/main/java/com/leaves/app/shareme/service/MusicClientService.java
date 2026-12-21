package com.leaves.app.shareme.service;

import android.content.Intent;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.IBinder;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import androidx.annotation.Nullable;
import android.util.Log;
import android.widget.Toast;

import com.google.gson.ExclusionStrategy;
import com.google.gson.FieldAttributes;
import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.koushikdutta.async.callback.CompletedCallback;
import com.koushikdutta.async.http.AsyncHttpClient;
import com.koushikdutta.async.http.WebSocket;
import com.leaves.app.shareme.Constant;
import com.leaves.app.shareme.bean.Message;
import com.leaves.app.shareme.bean.Frame;
import com.leaves.app.shareme.bean.Media;
import com.leaves.app.shareme.gson.GsonUtils;
import com.leaves.app.shareme.sync.SyncClock;
import com.leaves.app.shareme.ui.activity.MainActivity;

import net.majorkernelpanic.streaming.InputStream;
import net.majorkernelpanic.streaming.ReceiveSession;
import net.majorkernelpanic.streaming.rtp.OnPCMDataAvailableListener;
import net.majorkernelpanic.streaming.rtsp.RtspClient;

import java.util.Collections;
import java.util.List;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.TimeUnit;

import io.reactivex.Observable;
import io.reactivex.android.schedulers.AndroidSchedulers;
import io.reactivex.disposables.Disposable;
import io.reactivex.functions.Consumer;
import io.reactivex.schedulers.Schedulers;
import io.realm.RealmObject;

/**
 * Created by Leaves on 2017/4/18.
 */

public class MusicClientService extends AbsMusicService implements Runnable, RtspClient.Callback, OnPCMDataAvailableListener, WebSocket.StringCallback, CompletedCallback {
    private static final String TAG = "MusicClientService";

    private static final boolean DEBUG = false;
    private static final int MAX_FRAME_QUEUE = 200;
    private static final long BASE_RETRY_DELAY = 1000;
    private static final long MAX_RETRY_DELAY = 30000;
    private static final long RESYNC_THRESHOLD_MS = 150;
    private static final int RESYNC_CONFIRM_COUNT = 3;
    private static final long NTP_HEARTBEAT_MS = 2500;
    private static final int NTP_BURST_COUNT = 6;
    private static final long NTP_BURST_INTERVAL_MS = 120;
    private AudioTrack mAudioTrack;
    private ClientBinder mBinder;
    private ReceiveSession mSession;
    private RtspClient mClient;
    private String mServerIp;
    private Queue<Frame> mFrameQueue;
    private InputStream.Config mConfig;
    private WebSocket mConnectedWebSocket;
    private Gson mGson;
    private Thread mPlayThread;
    private final SyncClock mSyncClock = new SyncClock(14, RESYNC_THRESHOLD_MS);
    private volatile long mAnchorServerTimeMs = -1;
    private volatile long mAnchorTrackPosMs = 0;
    private volatile int mConsecutiveDriftCount = 0;
    private volatile long mLastCheckElapsedMs = 0;
    private MusicPlayerListener mMusicPlayerListener;
    private volatile long mPlayingRTPTime;
    private volatile long mLastQueuedRtpTime;
    private Disposable mPlayDisposable;
    private float mLeftF = 1;
    private float mRightF = 1;
    private Handler mHandler;
    private int mRetryAttempt;
    private boolean mReconnectScheduled;
    private final Runnable mNtpHeartbeatRunnable = new Runnable() {
        @Override
        public void run() {
            sendNtpPing();
            if (mHandler != null && mConnectedWebSocket != null) {
                mHandler.postDelayed(this, NTP_HEARTBEAT_MS);
            }
        }
    };
    private final Runnable mReconnectRunnable = new Runnable() {
        @Override
        public void run() {
            mReconnectScheduled = false;
            tryConnectToWebSocketServer();
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        mGson = new GsonBuilder()
                .setExclusionStrategies(new ExclusionStrategy() {
                    @Override
                    public boolean shouldSkipField(FieldAttributes f) {
                        return f.getDeclaringClass().equals(RealmObject.class);
                    }

                    @Override
                    public boolean shouldSkipClass(Class<?> clazz) {
                        return false;
                    }
                }).create();
        mHandler = new Handler(Looper.getMainLooper());
        // Configures the SessionBuilder
    }

    private void init() {
        mSession = new ReceiveSession.Builder()
                .setAudioDecoder(ReceiveSession.Builder.AUDIO_AAC)
                .setVideoDecoder(ReceiveSession.Builder.VIDEO_NONE)
                .setOnPCMDataAvailableListener(this)
                .build();
        mClient = new RtspClient();
        mClient.setSession(mSession);
        mClient.setCallback(this);
        mClient.setServerAddress(mServerIp, 7236);
        mClient.setStreamPath("");
        mPlayThread = new Thread(this);
        mPlayThread.setName("PlayThread");

        mFrameQueue = new ConcurrentLinkedQueue<>();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null) {
            //先建立实例，等webSocket通知再start
            String serverIp = intent.getStringExtra(Constant.Intent.SERVER_IP);
            if (serverIp != null) {
                mServerIp = serverIp;
                tryConnectToWebSocketServer();
            }
        }
        return START_STICKY;
    }

    private void tryConnectToWebSocketServer() {
        if (mConnectedWebSocket != null) {
            return;
        }
        //web socket
        AsyncHttpClient.getDefaultInstance().websocket("http://" + mServerIp + ":" + Constant.WebSocket.PORT, null,
                new AsyncHttpClient.WebSocketConnectCallback() {
                    @Override
                    public void onCompleted(Exception ex, WebSocket webSocket) {
                        if (ex != null) {
                            Log.e(TAG, "ex:" + ex.getMessage());
                            ex.printStackTrace();
                            scheduleReconnect();
                            return;
                        }
                        mConnectedWebSocket = webSocket;
                        mConnectedWebSocket.setClosedCallback(MusicClientService.this);
                        mRetryAttempt = 0;
                        cancelReconnect();
                        Observable.just(this)
                                .observeOn(AndroidSchedulers.mainThread())
                                .subscribe(new Consumer<AsyncHttpClient.WebSocketConnectCallback>() {
                                    @Override
                                    public void accept(AsyncHttpClient.WebSocketConnectCallback webSocketConnectCallback) throws Exception {
                                        Toast.makeText(MusicClientService.this, "连接至WebSocket服务器成功", Toast.LENGTH_SHORT).show();
                                    }
                                });
                        webSocket.setStringCallback(MusicClientService.this);
                        startNtpSyncLoop();
                    }
                });
    }

    private void sendNtpPing() {
        if (mConnectedWebSocket == null) {
            return;
        }
        long t0 = SystemClock.elapsedRealtime();
        mConnectedWebSocket.send(mGson.toJson(new Message<>(Message.TYPE_NTP_PING, Collections.singletonList(t0))));
    }

    private void startNtpSyncLoop() {
        if (mHandler == null) {
            return;
        }
        mSyncClock.reset();
        mHandler.removeCallbacks(mNtpHeartbeatRunnable);
        for (int i = 0; i < NTP_BURST_COUNT; i++) {
            mHandler.postDelayed(new Runnable() {
                @Override
                public void run() {
                    sendNtpPing();
                }
            }, i * NTP_BURST_INTERVAL_MS);
        }
        mHandler.postDelayed(mNtpHeartbeatRunnable, NTP_HEARTBEAT_MS);
    }

    private void scheduleReconnect() {
        if (mReconnectScheduled || mHandler == null) {
            return;
        }
        long delay = BASE_RETRY_DELAY << Math.min(mRetryAttempt, 5);
        delay = Math.min(delay, MAX_RETRY_DELAY);
        mRetryAttempt++;
        mReconnectScheduled = true;
        mHandler.postDelayed(mReconnectRunnable, delay);
    }

    private void cancelReconnect() {
        if (mHandler == null) {
            return;
        }
        mHandler.removeCallbacks(mReconnectRunnable);
        mReconnectScheduled = false;
    }

    @Override
    protected void pause() {
        super.pause();
        if (mAudioTrack != null) {
            mAudioTrack.pause();
            mAudioTrack.flush();
        }
        if (mMusicPlayerListener != null) {
            mMusicPlayerListener.onMusicPause(mMedia);
        }
    }

    @Override
    protected void start(boolean invalidate) {
        if (!mClient.isStreaming()) {
            Observable.just(mClient)
                    .subscribeOn(Schedulers.single())
                    .subscribe(new Consumer<RtspClient>() {
                        @Override
                        public void accept(RtspClient rtspClient) throws Exception {
                            mClient.startStream();
                        }
                    });
        }
        if (!mPlayThread.isAlive()) {
            mPlayThread.start();
        }
        if (mAudioTrack != null && !invalidate) {
            mAudioTrack.play();
        }
        if (mMusicPlayerListener != null) {
            mMusicPlayerListener.onMusicStart(mMedia);
        }
        mConsecutiveDriftCount = 0;
    }

    @Override
    protected void stop() {
        super.stop();
        mClient.stopStream();
        if (mAudioTrack != null) {
            mAudioTrack.stop();
        }
    }

    @Override
    public AbsMusicServiceBinder getBinder() {
        return mBinder;
    }

    @Override
    protected Intent getNotificationIntent() {
        return new Intent(this, MainActivity.class);
    }

    @Override
    protected void reset() {
        if (mPlayDisposable != null) {
            mPlayDisposable.dispose();
        }
        if (mPlayThread != null) {
            mPlayThread.interrupt();
        }
        if (mAudioTrack != null) {
            mAudioTrack.flush();
            mAudioTrack.release();
        }
        if (mClient != null) {
            mClient.release();
        }
        if (mFrameQueue != null) {
            mFrameQueue.clear();
        }
        mAnchorServerTimeMs = -1;
        mAnchorTrackPosMs = 0;
        mConsecutiveDriftCount = 0;
        init();
    }

//    private void playSilentIfNeeded(long timeStamp) {
//        if (mCurrentRtpTime == 0) {
//            mCurrentRtpTime = timeStamp;
//        }
//        while (mCurrentRtpTime + 1 != timeStamp && timeStamp > mCurrentRtpTime) {
//            try {
//                Log.d(TAG, "sleep for sync, mCurrent = " + mCurrentRtpTime + ",timeStamp = " + timeStamp);
//                Thread.sleep(mSleepTimeout);
//            } catch (InterruptedException e) {
//                e.printStackTrace();
//            }
//            mCurrentRtpTime++;
//        }
//        mCurrentRtpTime = timeStamp;
//    }


    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        if (mBinder == null) {
            mBinder = new ClientBinder();
        }
        return mBinder;
    }

    private void setConfig(InputStream.Config config) {
        int minBufferSize = AudioTrack.getMinBufferSize(config.sampleRate, AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_16BIT);
        mAudioTrack = new AudioTrack(
                AudioManager.STREAM_MUSIC,
                config.sampleRate,
                AudioFormat.CHANNEL_OUT_STEREO,
                AudioFormat.ENCODING_PCM_16BIT,
                minBufferSize,
                AudioTrack.MODE_STREAM
        );
        mPlayDisposable = Observable.just(mAudioTrack)
                .subscribeOn(Schedulers.io())
                .delay(Constant.DEFAULT_PLAY_TIME_DELAY, TimeUnit.MILLISECONDS)
                .subscribe(new Consumer<AudioTrack>() {
                    @Override
                    public void accept(AudioTrack audioTrack) throws Exception {
                        audioTrack.play();
                    }
                });
        mConfig = config;
    }

    @Override
    public void onRtspUpdate(int message, Exception exception) {
        if (exception != null) {
            Toast.makeText(this, "RTSP无法连接至服务器，请重试！", Toast.LENGTH_SHORT).show();
            exception.printStackTrace();
            //通知websocket服务器
//            if (mConnectedWebSocket != null) {
//                mConnectedWebSocket.send("");
//            }
        }
    }

    @Override
    public void onConfigured(InputStream.Config config) {
        setConfig(config);
    }

    @Override
    public void onPCMDataAvailable(long rtpTime, byte[] data) {
        Frame frame = new Frame();
        frame.setRtpTime(rtpTime);
        frame.setPCMData(data);
        if (mFrameQueue.size() >= MAX_FRAME_QUEUE) {
            mFrameQueue.poll();
        }
        mFrameQueue.add(frame);
        mLastQueuedRtpTime = rtpTime;
        if (DEBUG) Log.d(TAG, "onPCMDataAvailable" + ",timeStamp = " + rtpTime);
    }


    public void onSyncDataAvailable(long serverElapsedMs, long playTimeMs) {
        if (playTimeMs > 0) {
            mAnchorServerTimeMs = serverElapsedMs;
            mAnchorTrackPosMs = playTimeMs;
        }
    }


    private long getCurrentPosition() {
        return mPlayingRTPTime / 1000;
//        return (long) ((double) mByteHasWrite / mBytePerSecond * 1000L);
    }

    /**
     * 非主线程
     */
    @Override
    public void onStringAvailable(final String s) {
        if (mHandler != null) {
            mHandler.post(new Runnable() {
                @Override
                public void run() {
                    handleMessage(s);
                }
            });
        }
    }

    private void handleMessage(String s) {
        JsonObject object = mGson.fromJson(s, JsonObject.class);
        JsonElement type = object.get("type");
        if (type != null) {
            switch (type.getAsInt()) {
                case Message.TYPE_MEDIA:
                    Message<Media> mediaMessage = GsonUtils.fromJsonObject(mGson, s, Media.class);
                    if (mediaMessage != null) {
                        mMedia = mediaMessage.getObject();
                        mMedia.setImage("http://" + mServerIp + ":" + Constant.WebSocket.PORT + "/cover");
                        play(mMedia, true);
                    }
                    break;
                case Message.TYPE_PAUSE:
                    pause();
                    break;
                case Message.TYPE_RESUME:
                    play(mMedia, false);
                    break;
                case Message.TYPE_SYNC:
                    Message<List<Long>> syncMessage = GsonUtils.fromJsonArray(mGson, s, Long.class);
                    List<Long> times = syncMessage.getObject();
                    if (times != null && times.size() >= 2) {
                        onSyncDataAvailable(times.get(0), times.get(1));
                    }
                    break;
                case Message.TYPE_NTP_PONG:
                    Message<List<Long>> pongMessage = GsonUtils.fromJsonArray(mGson, s, Long.class);
                    List<Long> pong = pongMessage.getObject();
                    if (pong != null && pong.size() >= 3) {
                        long t3 = SystemClock.elapsedRealtime();
                        mSyncClock.recordSample(pong.get(0), pong.get(1), pong.get(2), t3);
                    }
                    break;
                case Message.TYPE_LIST:
                    Message<List<Media>> listMessage = GsonUtils.fromJsonArray(mGson, s, Media.class);
                    Constant.sPlayList = listMessage.getObject();
                    break;
            }
        }
    }

    @Override
    public void run() {
        try {
            while (!Thread.interrupted()) {
                if (mAudioTrack != null && mAudioTrack.getPlayState() == AudioTrack.PLAYSTATE_PLAYING) {
                    resyncIfSustainedDrift();
                    Frame frame = mFrameQueue.poll();
                    if (frame != null && mAudioTrack.getState() == AudioTrack.STATE_INITIALIZED) {
                        mPlayingRTPTime = frame.getRtpTime();
                        mAudioTrack.write(frame.getPCMData(), 0, frame.getPCMData().length);
                    } else {
                        Thread.sleep(5);
                    }
                } else {
                    Thread.sleep(20);
                }
            }
        } catch (InterruptedException e) {
            e.printStackTrace();
        }
    }

    private long getFramePlayTime(Frame frame) {
        if (frame != null) {
            return getFramePlayTime(frame.getRtpTime());
        }
        return 0;
    }

    private long getFramePlayTime(long rtpTime) {
//        if (mInitRtpTime == -1) {
//            mInitRtpTime = rtpTime;
//            return 0;
//        } else {
        return rtpTime / 1000;
//        long duration = rtpTime;
//        return (long) (mMsPerAACFrame * duration);
//        }
    }

    /**
     * First-principles gentle health check:
     * Only resync if drift exceeds RESYNC_THRESHOLD_MS for RESYNC_CONFIRM_COUNT consecutive seconds.
     * Avoids aggressive sleep/drop-frame oscillation and audio stutter.
     */
    private void resyncIfSustainedDrift() {
        if (!mSyncClock.hasSamples() || mAnchorServerTimeMs < 0) {
            return;
        }
        long now = SystemClock.elapsedRealtime();
        if (now - mLastCheckElapsedMs < 1000L) {
            return;
        }
        mLastCheckElapsedMs = now;

        long expectedMs = mSyncClock.computeExpectedPositionMs(mAnchorServerTimeMs, mAnchorTrackPosMs, true, now);
        long localMs = getCurrentPosition();
        if (mSyncClock.needsResync(localMs, expectedMs)) {
            mConsecutiveDriftCount++;
            if (mConsecutiveDriftCount >= RESYNC_CONFIRM_COUNT) {
                mConsecutiveDriftCount = 0;
                if (localMs < expectedMs) {
                    // Only catch up cleanly by dropping stale buffered frames
                    Frame frame;
                    while ((frame = mFrameQueue.peek()) != null && getFramePlayTime(frame) < expectedMs) {
                        mFrameQueue.poll();
                    }
                    Log.w(TAG, "resync catch-up to " + expectedMs + "ms (was " + localMs + "ms)");
                }
            }
        } else {
            mConsecutiveDriftCount = 0;
        }
    }

    @Override
    public int getLeftVolume() {
        return (int) (mLeftF * 100);
    }

    @Override
    public void setVolume(int left, int right) {
        if (left != -1) {
            mLeftF = (float) left / 100;
        }
        if (right != -1) {
            mRightF = (float) right / 100;
        }
        if (mAudioTrack != null) {
            mAudioTrack.setStereoVolume(mLeftF, mRightF);
        }
    }

    @Override
    public void moveToPrev() {

    }

    @Override
    public void moveToNext() {

    }

    @Override
    public int getRightVolume() {
        return (int) (mRightF * 100);
    }

    @Override
    public void onCompleted(Exception ex) {
        mConnectedWebSocket = null;
        scheduleReconnect();
    }

    @Override
    public void onDestroy() {
        cancelReconnect();
        if (mHandler != null) {
            mHandler.removeCallbacksAndMessages(null);
        }
        super.onDestroy();
    }


    public class ClientBinder extends AbsMusicServiceBinder {

        @Override
        public void play(Media media, boolean invalidate) {
            if (mConnectedWebSocket != null) {
                Message<Media> msg;
                if (invalidate) {
                    msg = new Message<>(Message.TYPE_PLAY, media);
                } else {
                    msg = new Message<>(Message.TYPE_RESUME, media);
                }
                mConnectedWebSocket.send(mGson.toJson(msg));
            }
        }

        @Override
        public void pause() {
            MusicClientService.this.pause();
            if (mConnectedWebSocket != null) {
                Message<Object> pause = new Message<>(Message.TYPE_PAUSE, null);
                mConnectedWebSocket.send(mGson.toJson(pause));
            }
        }


        @Override
        public void stop() {
            MusicClientService.this.reset();
        }

        @Override
        public boolean isConnectionAlive() {
            return mConnectedWebSocket != null;
        }

        @Override
        public void moveToNext() {
            MusicClientService.this.moveToNext();
            if (mConnectedWebSocket != null) {
                Message<Object> next = new Message<>(Message.TYPE_NEXT, null);
                mConnectedWebSocket.send(mGson.toJson(next));
            }
        }

        @Override
        public void moveToPrev() {
            MusicClientService.this.moveToPrev();
            if (mConnectedWebSocket != null) {
                Message<Object> prev = new Message<>(Message.TYPE_PREV, null);
                mConnectedWebSocket.send(mGson.toJson(prev));
            }
        }

        @Override
        public void setMusicPlayerListener(MusicPlayerListener musicPlayerListener) {
            mMusicPlayerListener = musicPlayerListener;
            if (mMedia != null && mMusicPlayerListener != null) {
                if (mState == STATE_PAUSED) {
                    mMusicPlayerListener.onMusicPause(mMedia);
                } else if (mState == STATE_PLAYING) {
                    mMusicPlayerListener.onMusicStart(mMedia);
                }
            }
        }

        @Override
        public boolean isBusy() {
            return false;
        }

        @Override
        public int getLeftVolume() {
            return MusicClientService.this.getLeftVolume();
        }

        @Override
        public int getRightVolume() {
            return MusicClientService.this.getRightVolume();
        }

        @Override
        public void setVolume(int left, int right) {
            MusicClientService.this.setVolume(left, right);
        }
    }
}
