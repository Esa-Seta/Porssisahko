import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { LineChart } from 'react-native-chart-kit';

const API_URL = 'https://api.porssisahko.net/v2/latest-prices.json';
const GREEN_COLOR = '#2e7d32';
const RED_COLOR = '#d32f2f';

// Raja, jonka ylittävä pörssihinta (snt/kWh, sis. alv) näytetään punaisena
const HIGH_PRICE_THRESHOLD = 10;
// Päiväsiirron aikaväli (tunnit, paikallista aikaa)
const DAY_START_HOUR = 7;
const DAY_END_HOUR = 22;

const FETCH_TIMEOUT_MS = 10000;
const CLOCK_TICK_MS = 30 * 1000;
const SETTINGS_KEY = 'porssisahko.settings.v1';

// Oletusarvot, joita käytetään kunnes käyttäjä muuttaa niitä (muutokset tallentuvat puhelimeen)
const DEFAULT_SETTINGS = {
  margin: '0.5',
  transferDay: '5.11',
  transferNight: '3.12',
  fixedPrice: '12.0',
};

const toNumber = (text) => {
  const n = parseFloat(String(text).replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};

const isDayTime = (date) => {
  const h = date.getHours();
  return h >= DAY_START_HOUR && h < DAY_END_HOUR;
};

const pad2 = (n) => String(n).padStart(2, '0');
const formatTime = (date) => `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;

// Muuttaa API:n vastauksen aikajärjestykseen ja varmistaa, että jokaisella jaksolla on loppuaika.
// Toimii sekä 15 minuutin että tunnin hinnoilla.
const parsePrices = (rawList) => {
  const list = rawList
    .map((p) => ({
      price: Number(p.price),
      start: new Date(p.startDate),
      end: p.endDate ? new Date(p.endDate) : null,
    }))
    .filter((p) => Number.isFinite(p.price) && !isNaN(p.start.getTime()))
    .sort((a, b) => a.start - b.start);

  list.forEach((p, i) => {
    if (!p.end || isNaN(p.end.getTime())) {
      const next = list[i + 1];
      p.end = next ? next.start : new Date(p.start.getTime() + 15 * 60 * 1000);
    }
  });
  return list;
};

function SettingInput({ label, value, onChange }) {
  return (
    <View style={styles.inputRow}>
      <Text style={styles.inputLabel}>{label}</Text>
      <TextInput
        style={styles.input}
        keyboardType="decimal-pad"
        value={value}
        onChangeText={onChange}
        selectTextOnFocus
      />
    </View>
  );
}

export default function App() {
  const [prices, setPrices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [lastFetched, setLastFetched] = useState(null);
  const [now, setNow] = useState(() => new Date());
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);

  const settingsLoaded = useRef(false);
  const appState = useRef(AppState.currentState);
  const { width, height } = useWindowDimensions();
  const isLandscape = width > height;

  // --- HINTOJEN HAKU ---
  const fetchPrices = useCallback(async (isManualRefresh = false) => {
    if (isManualRefresh) setRefreshing(true);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
      const response = await fetch(API_URL, {
        signal: controller.signal,
        headers: { 'User-Agent': 'PorssisahkoGraafiApp/1.6' },
      });
      if (!response.ok) throw new Error(`Palvelinvirhe: ${response.status}`);

      const json = await response.json();
      if (!Array.isArray(json.prices) || json.prices.length === 0) throw new Error('Palvelin palautti tyhjän hintalistan');

      setPrices(parsePrices(json.prices));
      setLastFetched(new Date());
      setError(null);
    } catch (e) {
      // Vanhat hinnat jäävät näkyviin, käyttäjälle näytetään virhe
      setError(e.name === 'AbortError' ? 'Aikakatkaisu – tarkista verkkoyhteys' : e.message);
    } finally {
      clearTimeout(timeout);
      setLoading(false);
      setRefreshing(false);
      setNow(new Date());
    }
  }, []);

  // Ensimmäinen haku + uusi haku aina kun appi palaa etualalle (taustalla, ilman koko ruudun latausta)
  useEffect(() => {
    // fetchPrices asettaa tilan vasta verkkohaun jälkeen (await), joten tämä on tarkoituksellista
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchPrices();
    const subscription = AppState.addEventListener('change', (nextAppState) => {
      if (appState.current.match(/inactive|background/) && nextAppState === 'active') {
        fetchPrices();
      }
      appState.current = nextAppState;
    });
    return () => subscription.remove();
  }, [fetchPrices]);

  // Kello: kuluva hinta ja kaavio päivittyvät, vaikka appi olisi auki pitkään
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), CLOCK_TICK_MS);
    return () => clearInterval(id);
  }, []);

  // --- ASETUSTEN TALLENNUS ---
  useEffect(() => {
    AsyncStorage.getItem(SETTINGS_KEY)
      .then((raw) => {
        if (raw) setSettings({ ...DEFAULT_SETTINGS, ...JSON.parse(raw) });
      })
      .catch(() => {})
      .finally(() => {
        settingsLoaded.current = true;
      });
  }, []);

  useEffect(() => {
    if (!settingsLoaded.current) return;
    AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)).catch(() => {});
  }, [settings]);

  const updateSetting = (key) => (text) => setSettings((prev) => ({ ...prev, [key]: text }));

  if (loading && prices.length === 0) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={GREEN_COLOR} />
      </View>
    );
  }

  // --- HINTOJEN LASKENTALOGIIKKA ---
  const margin = toNumber(settings.margin);
  const transferDay = toNumber(settings.transferDay);
  const transferNight = toNumber(settings.transferNight);
  const fixedPrice = toNumber(settings.fixedPrice);

  const transferAt = (date) => (isDayTime(date) ? transferDay : transferNight);
  const totalAt = (spot, date) => spot + margin + transferAt(date);

  // Kuluva jakso (15 min tai tunti) – ei koskaan "lähin arvaus"
  const currentItem = prices.find((p) => p.start <= now && now < p.end) || null;

  // Tulevat jaksot, mukaan lukien kuluvan tunnin alku tuntikeskiarvoa varten
  const currentHourStart = new Date(now);
  currentHourStart.setMinutes(0, 0, 0);
  const upcoming = prices.filter((p) => p.end > currentHourStart);

  // Kaavioon tuntikeskiarvot: 15 min hinnoilla pisteitä olisi ~150, mikä on puhelimella sekava ja raskas
  const hourly = [];
  upcoming.forEach((p) => {
    const hourStart = new Date(p.start);
    hourStart.setMinutes(0, 0, 0);
    const last = hourly[hourly.length - 1];
    if (last && last.start.getTime() === hourStart.getTime()) {
      last.sum += p.price;
      last.count += 1;
    } else {
      hourly.push({ start: hourStart, sum: p.price, count: 1 });
    }
  });
  const hourlyPoints = hourly.map((h) => {
    const spot = h.sum / h.count;
    return { start: h.start, spot, total: totalAt(spot, h.start) };
  });

  // Alin ja ylin kokonaishinta tulevista jaksoista (tarkalla resoluutiolla)
  const futureTotals = prices.filter((p) => p.end > now).map((p) => totalAt(p.price, p.start));
  const minPrice = futureTotals.length > 0 ? Math.min(...futureTotals) : 0;
  const maxPrice = futureTotals.length > 0 ? Math.max(...futureTotals) : 0;

  // Vertailu kiinteään sopimukseen. Siirtohinta on sama molemmissa, joten se kumoutuu erotuksesta.
  const displayCurrentPrice = currentItem ? totalAt(currentItem.price, currentItem.start) : null;
  const isCurrentPriceHigh = currentItem !== null && currentItem.price >= HIGH_PRICE_THRESHOLD;
  const priceDiff = currentItem ? currentItem.price + margin - fixedPrice : 0;

  // --- KAAVION DATA JA LABELIT ---
  const totalItems = hourlyPoints.length;
  const labelInterval = isLandscape ? 2 : totalItems > 20 ? 4 : 2;

  const labels = hourlyPoints.map((point, index) => {
    const hours = point.start.getHours();
    if (hours === 0 && index > 0) return `${point.start.getDate()}.${point.start.getMonth() + 1}.`;
    if (index % labelInterval === 0 || index === totalItems - 1) return pad2(hours);
    return '';
  });

  const chartData = totalItems > 0
    ? { labels, datasets: [{ data: hourlyPoints.map((p) => p.total) }] }
    : null;

  const computedChartWidth = isLandscape ? width - 40 : width - 32;
  const computedChartHeight = isLandscape ? Math.max(height - 170, 150) : 250;

  return (
    <ScrollView
      contentContainerStyle={[styles.container, isLandscape && styles.containerLandscape]}
      bounces={false}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
    >
      <View style={[styles.headerContainer, isLandscape && styles.headerContainerLandscape]}>
        <Text style={styles.title}>Pörssisähkö Nyt</Text>

        <View style={styles.priceRow}>
          {/* VASEN: Alin & Ylin kokonaishinta */}
          {isLandscape && (
            <View style={styles.sideContainerLeft}>
              <Text style={styles.sideLabel}>Alin: <Text style={styles.sideValue}>{minPrice.toFixed(2)}</Text></Text>
              <Text style={styles.sideLabel}>Ylin: <Text style={styles.sideValue}>{maxPrice.toFixed(2)}</Text></Text>
            </View>
          )}

          {/* KESKELLÄ: Kuluvan jakson kokonaishinta */}
          {displayCurrentPrice !== null && (
            <View style={styles.mainPriceContainer}>
              <Text
                style={[
                  styles.price,
                  { color: isCurrentPriceHigh ? RED_COLOR : GREEN_COLOR },
                  isLandscape && styles.priceLandscape,
                ]}
              >
                {displayCurrentPrice.toFixed(2)} c/kWh
              </Text>
              <Text style={styles.periodLabel}>
                {formatTime(currentItem.start)}–{formatTime(currentItem.end)}
              </Text>
            </View>
          )}

          {/* OIKEALLA: Erotus kiinteään sopimukseen */}
          {displayCurrentPrice !== null && (
            <View style={styles.sideContainerRight}>
              <Text
                style={[
                  styles.diffValue,
                  { color: priceDiff > 0 ? RED_COLOR : GREEN_COLOR },
                  isLandscape && styles.diffValueLandscape,
                ]}
              >
                {priceDiff > 0 ? `+${priceDiff.toFixed(2)}` : priceDiff.toFixed(2)} c
              </Text>
              <Text style={styles.diffLabel}>
                {priceDiff > 0 ? 'Kiinteää kalliimpi' : 'Kiinteää halvempi'}
              </Text>
            </View>
          )}
        </View>

        <TouchableOpacity
          style={[styles.button, isCurrentPriceHigh && styles.buttonRed, refreshing && styles.buttonDisabled]}
          onPress={() => fetchPrices(true)}
          disabled={refreshing}
        >
          <Text style={styles.buttonText}>{refreshing ? 'Päivitetään...' : 'Päivitä'}</Text>
        </TouchableOpacity>

        {lastFetched && <Text style={styles.updatedText}>Haettu {formatTime(lastFetched)}</Text>}
        {error && <Text style={styles.errorText}>{error}</Text>}
      </View>

      {chartData ? (
        <View style={styles.chartContainer}>
          <Text style={styles.subtitle}>Tulevat tunnit, tuntikeskiarvo (snt/kWh)</Text>
          <LineChart
            data={chartData}
            width={computedChartWidth}
            height={computedChartHeight}
            fromZero
            chartConfig={{
              backgroundColor: '#ffffff',
              backgroundGradientFrom: '#ffffff',
              backgroundGradientTo: '#ffffff',
              decimalPlaces: 1,
              color: () => 'rgba(0, 0, 0, 0.2)',
              labelColor: () => 'rgba(0, 0, 0, 0.8)',
              propsForDots: { r: '3', strokeWidth: '0' },
            }}
            getDotColor={(dataPoint, index) =>
              hourlyPoints[index] && hourlyPoints[index].spot >= HIGH_PRICE_THRESHOLD ? RED_COLOR : GREEN_COLOR
            }
            bezier
            style={styles.chart}
          />
        </View>
      ) : (
        <Text style={styles.errorText}>Hintoja ei voitu ladata.</Text>
      )}

      {/* ASETUKSET LISÄKULUILLE JA KIINTEÄLLE SOPIMUKSELLE */}
      <View style={styles.settingsContainer}>
        <Text style={styles.settingsTitle}>Omat lisäkulut & Vertailuhinta (snt/kWh)</Text>
        <SettingInput label="Marginaali (komissio):" value={settings.margin} onChange={updateSetting('margin')} />
        <SettingInput
          label={`Siirtohinta (päivä ${pad2(DAY_START_HOUR)}-${DAY_END_HOUR}):`}
          value={settings.transferDay}
          onChange={updateSetting('transferDay')}
        />
        <SettingInput
          label={`Siirtohinta (yö ${DAY_END_HOUR}-${pad2(DAY_START_HOUR)}):`}
          value={settings.transferNight}
          onChange={updateSetting('transferNight')}
        />
        <SettingInput label="Kiinteä sopimus (energia):" value={settings.fixedPrice} onChange={updateSetting('fixedPrice')} />
        <TouchableOpacity onPress={() => setSettings(DEFAULT_SETTINGS)}>
          <Text style={styles.resetText}>Palauta oletusarvot</Text>
        </TouchableOpacity>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'flex-start',
    padding: 16,
    paddingTop: 50,
    paddingBottom: 40,
  },
  containerLandscape: {
    paddingVertical: 10,
    paddingHorizontal: 20,
    justifyContent: 'flex-start',
    paddingTop: 15,
  },
  center: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#fff',
  },
  headerContainer: {
    alignItems: 'center',
    marginBottom: 8,
    width: '100%',
  },
  headerContainerLandscape: {
    marginBottom: 4,
  },
  title: {
    fontSize: 20,
    fontWeight: 'bold',
    color: '#333',
  },
  priceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    marginVertical: 4,
  },
  mainPriceContainer: {
    alignItems: 'center',
    marginHorizontal: 16,
  },
  price: {
    fontSize: 34,
    fontWeight: 'bold',
  },
  priceLandscape: {
    fontSize: 26,
  },
  periodLabel: {
    fontSize: 12,
    color: '#666',
  },
  sideContainerLeft: {
    alignItems: 'flex-end',
    justifyContent: 'center',
    minWidth: 90,
  },
  sideLabel: {
    fontSize: 12,
    color: '#666',
  },
  sideValue: {
    fontWeight: 'bold',
    color: '#333',
  },
  sideContainerRight: {
    alignItems: 'flex-start',
    justifyContent: 'center',
    minWidth: 90,
  },
  diffValue: {
    fontSize: 18,
    fontWeight: 'bold',
  },
  diffValueLandscape: {
    fontSize: 16,
  },
  diffLabel: {
    fontSize: 11,
    color: '#666',
  },
  button: {
    backgroundColor: GREEN_COLOR,
    paddingVertical: 6,
    paddingHorizontal: 16,
    borderRadius: 20,
    marginTop: 4,
  },
  buttonRed: {
    backgroundColor: RED_COLOR,
  },
  buttonDisabled: {
    backgroundColor: '#aaa',
  },
  buttonText: {
    color: '#fff',
    fontWeight: 'bold',
    fontSize: 14,
  },
  updatedText: {
    fontSize: 11,
    color: '#999',
    marginTop: 4,
  },
  chartContainer: {
    alignItems: 'center',
    width: '100%',
  },
  subtitle: {
    fontSize: 14,
    color: '#666',
  },
  chart: {
    marginVertical: 4,
    borderRadius: 16,
  },
  errorText: {
    color: RED_COLOR,
    fontSize: 14,
    textAlign: 'center',
    marginTop: 4,
  },
  settingsContainer: {
    width: '100%',
    marginTop: 16,
    padding: 16,
    backgroundColor: '#f8f9fa',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#eee',
  },
  settingsTitle: {
    fontSize: 16,
    fontWeight: 'bold',
    marginBottom: 12,
    color: '#333',
  },
  inputRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  inputLabel: {
    fontSize: 14,
    color: '#555',
    flex: 1,
  },
  input: {
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#ccc',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    width: 80,
    textAlign: 'right',
    fontSize: 16,
  },
  resetText: {
    color: '#666',
    fontSize: 13,
    textAlign: 'right',
    marginTop: 4,
    textDecorationLine: 'underline',
  },
});
