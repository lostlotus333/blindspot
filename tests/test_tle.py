import pytest

from blindspot.tle import (TLEFormatError, alpha5_decode, alpha5_encode, normalise_omm, omm_to_tle,
                           parse_omm_epoch, tle_to_omm, verify_checksum)

ISS_L1 = "1 25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927"
ISS_L2 = "2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.72125391563537"


@pytest.mark.parametrize("number,text", [(0, "00000"), (25544, "25544"), (99999, "99999"),
                                         (100000, "A0000"), (180000, "J0000"), (234567, "P4567"),
                                         (270000, "T0000"), (339999, "Z9999")])
def test_alpha5_round_trip(number, text):
    assert alpha5_encode(number) == text
    assert alpha5_decode(text) == number


@pytest.mark.parametrize("bad", [-1, 340000])
def test_alpha5_encode_rejects_out_of_range(bad):
    with pytest.raises(TLEFormatError):
        alpha5_encode(bad)


@pytest.mark.parametrize("bad", ["", "I0000", "O1234", "A12", "AB123"])
def test_alpha5_decode_rejects_invalid(bad):
    with pytest.raises(TLEFormatError):
        alpha5_decode(bad)


def test_checksums_of_reference_tle():
    assert verify_checksum(ISS_L1) and verify_checksum(ISS_L2)


def test_tle_round_trip_is_byte_exact():
    assert omm_to_tle(tle_to_omm("ISS", ISS_L1, ISS_L2)) == (ISS_L1, ISS_L2)


def test_six_digit_object_uses_alpha5_and_valid_checksums():
    record = tle_to_omm("TEST", ISS_L1, ISS_L2)
    record["NORAD_CAT_ID"] = 100000
    line1, line2 = omm_to_tle(record)
    assert line1[2:7] == "A0000" and line2[2:7] == "A0000"
    assert verify_checksum(line1) and verify_checksum(line2)


def test_epoch_parsing_variants():
    assert parse_omm_epoch("2026-07-11T00:00:00").isoformat() == "2026-07-11T00:00:00+00:00"
    assert parse_omm_epoch("2026-07-11T01:02:03.5Z").microsecond == 500000
    with pytest.raises(TLEFormatError):
        parse_omm_epoch("yesterday")


def test_normalise_reports_missing_fields():
    with pytest.raises(TLEFormatError, match="MEAN_MOTION"):
        normalise_omm({"OBJECT_NAME": "X"})
