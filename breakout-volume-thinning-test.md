# Breakout with thinning volume: STAY or QUIT, 26/12/2026

Idea tested: after a breakout, does falling volume tell when to stay and when to quit?

## Result

Not proved. Do not make it an alarm yet.

- QUIT was wrong more often than right: in 60% of cases price went up 5% first, in 33% it fell 5% first.
- STAY did not help: 31% went up 5% first, 62% fell 5% first. Holding the level with volume NOT thinning gave 37% and 57%.
- The counts are small (33 and 47 separate moves). The day-wise ranges cross zero, so the opposite is also not proved.

## Rules used

- 1-minute candles made from `ticks/`, 13/11/2026 to 24/12/2026. 23 days had a breakout. Some days have only a few hours of ticks.
- Breakout: candle closes above the high of the last 15 candles, option price 5 or more.
- STAY: breakout volume 1.5x the middle volume of those 15 candles or more, next 3 candles close above the level, their average volume under 0.7x of the breakout candle. Judged from the 3rd candle.
- QUIT: within 10 candles, a new high while volume fell 2 candles in a row, then a close back under the level. Judged from that close.
- Result: the next 10 minutes. If one candle touched both +5% and -5%, it is counted as -5%.
- "moves": nearby strikes on the same side breaking out in the same 10 minutes count as one move.
- "ctrl" rows are the same situation without the volume part, for comparison.
- Charges and slippage are not included.

## Numbers, five settings

```

== lookback 10m, big vol 1.5x, price>=5.0, thin<0.7: 2065 breakouts, 24 days
signal                                         n  moves  avg10m%    95% range (by day)   up% +5 first -5 first
QUIT  thin rise, then back under              74     36     2.61      -2.57 to 10.60     54       50       37
STAY  big + thin + hold                      144     45     8.25      -3.83 to 27.48     42       27       63
breakout: all                               1848    458    -0.84      -2.11 to  0.57     40       35       58
breakout: big vol                           1005    282    -0.23      -2.88 to  2.60     40       31       61
breakout: normal vol                         843    297    -1.07      -1.88 to -0.10     42       37       54
ctrl  back under, no thin rise              1217    345    -0.04      -1.90 to  1.72     45       45       48
ctrl  big + NOT thin + hold                  334    109     0.63      -3.20 to  5.26     41       36       57
ctrl  new high, vol rising                   666    185    -0.86      -3.29 to  1.88     39       41       54
hold 3 candles: any vol                      823    210     0.57      -2.03 to  3.29     41       37       56
thin rise only (new high, vol falling)       254     93    -1.44      -4.42 to  0.48     43       37       54

== lookback 15m, big vol 1.5x, price>=15.0, thin<0.7: 1447 breakouts, 23 days
signal                                         n  moves  avg10m%    95% range (by day)   up% +5 first -5 first
QUIT  thin rise, then back under              65     32     2.27      -1.94 to  7.00     59       59       34
STAY  big + thin + hold                      115     48    -2.99      -4.99 to -0.56     39       29       61
breakout: all                               1291    306    -0.36      -2.52 to  2.23     41       36       56
breakout: big vol                            844    229    -1.73      -4.14 to  0.48     40       34       57
breakout: normal vol                         447    161     1.08      -1.62 to  5.13     44       39       53
ctrl  back under, no thin rise               853    221    -0.85      -2.46 to  0.82     48       42       50
ctrl  big + NOT thin + hold                  295     82    -1.28      -5.82 to  4.37     39       34       59
ctrl  new high, vol rising                   486    133     0.13      -2.91 to  3.32     41       34       60
hold 3 candles: any vol                      621    152     0.36      -2.46 to  3.64     44       36       58
thin rise only (new high, vol falling)       189     70    -0.04      -2.19 to  1.78     49       37       58

== lookback 15m, big vol 1.5x, price>=5.0, thin<0.7: 1534 breakouts, 23 days
signal                                         n  moves  avg10m%    95% range (by day)   up% +5 first -5 first
QUIT  thin rise, then back under              67     33     2.13      -1.68 to  6.60     58       60       33
STAY  big + thin + hold                      115     47     5.30      -4.94 to 22.86     38       31       62
breakout: all                               1370    335    -0.77      -2.64 to  1.46     40       35       57
breakout: big vol                            884    244    -1.94      -4.05 to -0.10     38       32       58
breakout: normal vol                         486    184     0.76      -1.91 to  4.23     42       38       55
ctrl  back under, no thin rise               909    248    -1.70      -3.38 to -0.15     45       42       49
ctrl  big + NOT thin + hold                  308     89    -0.19      -4.32 to  4.87     42       37       57
ctrl  new high, vol rising                   516    144     0.11      -3.14 to  3.11     40       36       59
hold 3 candles: any vol                      650    164     1.16      -2.36 to  5.18     43       36       59
thin rise only (new high, vol falling)       194     72    -0.10      -2.37 to  1.67     49       39       55

== lookback 15m, big vol 2.0x, price>=5.0, thin<0.5: 1534 breakouts, 23 days
signal                                         n  moves  avg10m%    95% range (by day)   up% +5 first -5 first
QUIT  thin rise, then back under              67     33     2.13      -1.68 to  6.60     58       60       33
STAY  big + thin + hold                       40     23    -1.71      -4.90 to  1.59     43       50       50
breakout: all                               1370    335    -0.77      -2.65 to  1.26     40       35       57
breakout: big vol                            551    158     0.69      -2.13 to  4.52     42       35       54
breakout: normal vol                         819    256    -1.34      -2.89 to  0.53     40       36       57
ctrl  back under, no thin rise               909    248    -1.70      -3.23 to -0.21     45       42       49
ctrl  big + NOT thin + hold                  251     71     1.49      -5.25 to 10.71     42       32       60
ctrl  new high, vol rising                   516    144     0.11      -2.85 to  3.16     40       36       59
hold 3 candles: any vol                      650    164     1.16      -2.24 to  5.05     43       36       59
thin rise only (new high, vol falling)       194     72    -0.10      -2.36 to  1.67     49       39       55

== lookback 30m, big vol 1.5x, price>=5.0, thin<0.7: 896 breakouts, 22 days
signal                                         n  moves  avg10m%    95% range (by day)   up% +5 first -5 first
QUIT  thin rise, then back under              38     15     6.81      -1.09 to 17.95     67       60       36
STAY  big + thin + hold                       86     31     0.45      -3.41 to  5.89     48       34       58
breakout: all                                833    179    -1.28      -3.77 to  1.50     42       38       56
breakout: big vol                            598    142    -1.49      -4.76 to  1.41     43       38       54
breakout: normal vol                         235     94    -0.01      -2.84 to  2.94     43       40       57
ctrl  back under, no thin rise               595    146     1.02      -2.03 to  5.26     47       46       47
ctrl  big + NOT thin + hold                  203     54    -1.94      -5.64 to  2.17     42       39       56
ctrl  new high, vol rising                   291     77    -0.75      -3.96 to  2.78     43       33       64
hold 3 candles: any vol                      365     89     0.56      -3.01 to  4.30     49       42       55
thin rise only (new high, vol falling)       106     38    -0.70      -4.24 to  1.52     55       33       63
```
