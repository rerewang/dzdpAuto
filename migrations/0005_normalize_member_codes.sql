UPDATE members
SET member_code = printf('%03d', id)
WHERE member_code IS NULL OR member_code != printf('%03d', id);
