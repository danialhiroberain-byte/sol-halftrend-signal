package com.solhalftrend;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;

import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import org.json.JSONArray;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;

public class SignalWorker extends Worker {

    private static final String PREFS = "solhalftrend";
    private static final String KEY_LAST_CLOSE = "lastClose";
    private static final String CHANNEL_ID = "signals";

    private static final String[] HOSTS = {
            "https://data-api.binance.vision",
            "https://api1.binance.com",
            "https://api2.binance.com",
            "https://api3.binance.com",
    };

    public SignalWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        try {
            List<Candle> all = fetchKlines();
            if (all.size() < 120) return Result.retry();
            List<Candle> closed = new ArrayList<>(all.subList(0, all.size() - 1));
            CalcResult calc = calcHalfTrend(closed);
            int li = closed.size() - 1;
            Candle lastC = closed.get(li);
            boolean buy = calc.buy[li];
            boolean sell = calc.sell[li];

            SharedPreferences sp = getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            long last = sp.getLong(KEY_LAST_CLOSE, 0L);
            // First run: store baseline, do not notify for old candles.
            if (last == 0L) {
                sp.edit().putLong(KEY_LAST_CLOSE, lastC.t).apply();
                return Result.success();
            }
            // Notify for every new closed candle that carries a signal.
            for (int i = 0; i < closed.size(); i++) {
                Candle c = closed.get(i);
                if (c.t <= last) continue;
                if (calc.buy[i] || calc.sell[i]) {
                    String title = calc.buy[i] ? "سیگنال خرید SOLUSDT" : "سیگنال فروش SOLUSDT";
                    showNotification(title, "قیمت: " + c.c);
                }
            }
            sp.edit().putLong(KEY_LAST_CLOSE, lastC.t).apply();
            return Result.success();
        } catch (Exception e) {
            return Result.retry();
        }
    }

    private List<Candle> fetchKlines() throws Exception {
        String path = "/api/v3/klines?symbol=SOLUSDT&interval=15m&limit=500";
        Exception lastErr = null;
        for (String host : HOSTS) {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(host + path);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestProperty("User-Agent", "sol-halftrend/1.0");
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(8000);
                if (conn.getResponseCode() != 200) throw new Exception("HTTP " + conn.getResponseCode());
                BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream()));
                StringBuilder sb = new StringBuilder();
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
                br.close();
                org.json.JSONArray arr = new org.json.JSONArray(sb.toString());
                if (arr.length() < 120) throw new Exception("not enough candles");
                List<Candle> out = new ArrayList<>();
                for (int i = 0; i < arr.length(); i++) {
                    org.json.JSONArray k = arr.getJSONArray(i);
                    Candle c = new Candle();
                    c.t = k.getLong(0);
                    c.o = k.getDouble(1);
                    c.h = k.getDouble(2);
                    c.l = k.getDouble(3);
                    c.c = k.getDouble(4);
                    c.closeTime = k.getLong(6);
                    out.add(c);
                }
                return out;
            } catch (Exception e) {
                lastErr = e;
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
        throw lastErr != null ? lastErr : new Exception("no data");
    }

    private void showNotification(String title, String body) {
        Context ctx = getApplicationContext();
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "سیگنال‌ها", NotificationManager.IMPORTANCE_HIGH);
            ch.enableVibration(true);
            nm.createNotificationChannel(ch);
        }
        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(title)
                .setContentText(body)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setDefaults(NotificationCompat.DEFAULT_ALL);
        nm.notify((int) (System.currentTimeMillis() & 0xfffffff), b.build());
    }

    /* ---------- HalfTrend port ---------- */
    private static class Candle {
        long t;
        double o, h, l, c;
        long closeTime;
    }

    private static class CalcResult {
        boolean[] buy;
        boolean[] sell;
    }

    private CalcResult calcHalfTrend(List<Candle> candles) {
        int n = candles.size();
        double[] high = new double[n];
        double[] low = new double[n];
        double[] close = new double[n];
        for (int i = 0; i < n; i++) {
            high[i] = candles.get(i).h;
            low[i] = candles.get(i).l;
            close[i] = candles.get(i).c;
        }
        boolean[] buy = new boolean[n];
        boolean[] sell = new boolean[n];
        CalcResult res = new CalcResult();
        res.buy = buy;
        res.sell = sell;
        if (n == 0) return res;

        int amplitude = 2;
        int channelDeviation = 2;
        int atrLen = 100;

        double[] tr = new double[n];
        for (int i = 0; i < n; i++) {
            double pc = i > 0 ? close[i - 1] : close[i];
            tr[i] = i == 0 ? high[i] - low[i]
                    : Math.max(high[i] - low[i], Math.max(Math.abs(high[i] - pc), Math.abs(low[i] - pc)));
        }
        Double[] rma = new Double[n];
        double seed = 0;
        for (int i = 0; i < n; i++) {
            if (i < atrLen) {
                seed += tr[i];
                if (i == atrLen - 1) rma[i] = seed / atrLen;
            } else {
                rma[i] = (tr[i] + (atrLen - 1) * rma[i - 1]) / atrLen;
            }
        }

        int trend = 0;
        int nextTrend = 0;
        Double maxLowPrice = null;
        Double minHighPrice = null;
        double up = 0;
        double down = 0;

        for (int i = 0; i < n; i++) {
            if (i == 0) {
                maxLowPrice = low[0];
                minHighPrice = high[0];
            }
            Integer prevTrend = (i == 0) ? null : trend;
            double prevLow = (i == 0) ? low[0] : low[i - 1];
            double prevHigh = (i == 0) ? high[0] : high[i - 1];
            Double prevUp = (i == 0) ? null : up;
            Double prevDown = (i == 0) ? null : down;

            Double atr2 = (rma[i] == null) ? null : rma[i] / 2.0;

            int highestOff = 0;
            double bestHigh = high[i];
            for (int k = 1; k < amplitude && i - k >= 0; k++) {
                if (high[i - k] > bestHigh) {
                    bestHigh = high[i - k];
                    highestOff = k;
                }
            }
            int lowestOff = 0;
            double bestLow = low[i];
            for (int k = 1; k < amplitude && i - k >= 0; k++) {
                if (low[i - k] < bestLow) {
                    bestLow = low[i - k];
                    lowestOff = k;
                }
            }
            double highPrice = high[i - highestOff];
            double lowPrice = low[i - lowestOff];

            Double highma = null;
            if (i >= amplitude - 1) {
                double s = 0;
                for (int k = i - amplitude + 1; k <= i; k++) s += high[k];
                highma = s / amplitude;
            }
            Double lowma = null;
            if (i >= amplitude - 1) {
                double s = 0;
                for (int k = i - amplitude + 1; k <= i; k++) s += low[k];
                lowma = s / amplitude;
            }

            Double arrowUp = null;
            Double arrowDown = null;

            if (nextTrend == 1) {
                maxLowPrice = Math.max(lowPrice, maxLowPrice);
                if (highma != null && highma < maxLowPrice && close[i] < prevLow) {
                    trend = 1;
                    nextTrend = 0;
                    minHighPrice = highPrice;
                }
            } else {
                minHighPrice = Math.min(highPrice, minHighPrice);
                if (lowma != null && lowma > minHighPrice && close[i] > prevHigh) {
                    trend = 0;
                    nextTrend = 1;
                    maxLowPrice = lowPrice;
                }
            }

            if (trend == 0) {
                if (prevTrend != null && prevTrend != 0) {
                    up = (prevDown == null) ? down : prevDown;
                    arrowUp = (atr2 == null) ? null : up - atr2;
                } else {
                    up = (prevUp == null) ? maxLowPrice : Math.max(maxLowPrice, prevUp);
                }
            } else {
                if (prevTrend != null && prevTrend != 1) {
                    down = (prevUp == null) ? up : prevUp;
                    arrowDown = (atr2 == null) ? null : down + atr2;
                } else {
                    down = (prevDown == null) ? minHighPrice : Math.min(minHighPrice, prevDown);
                }
            }

            buy[i] = (arrowUp != null && trend == 0 && prevTrend != null && prevTrend == 1);
            sell[i] = (arrowDown != null && trend == 1 && prevTrend != null && prevTrend == 0);
        }
        return res;
    }
}
