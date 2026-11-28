create database if not exists novel_t;

use novel_t;

-- Buat tabel disini mulai dari tabel user id , username , email , password, created_at, image_url
CREATE TABLE users (
    id int AUTO_INCREMENT not null primary key,
    username VARCHAR(255) NOT NULL, -- ??
    email VARCHAR(255) NOT NULL,
    password VARCHAR(255) NOT NULL,
    created_at datetime default CURRENT_TIMESTAMP, -- ??
    image_url text NULL
);

ALTER TABLE users
ADD COLUMN role VARCHAR(50) NOT NULL DEFAULT 'users' ;


-- Buat tabel novels id , user_id, chapter, content, image_url, created_at

CREATE TABLE novels (
    id int AUTO_INCREMENT not null primary key,
    user_id int,
    chapter int,
    content text NOT NULL,
    image_url text NULL,
    created_at datetime default CURRENT_TIMESTAMP, -- ??
    constraint fk_novels_users foreign key (user_id) REFERENCES users(id) -- constrain ketika mencoba menghubungkan 2 tabel
);



-- next table likes -> id,user_id, novels_id, created_at, updated_at
CREATE TABLE likes (
    id int AUTO_INCREMENT not null primary key,
    user_id int,
    novels_id int,
    created_at datetime default CURRENT_TIMESTAMP,
    updated_at datetime default CURRENT_TIMESTAMP, -- ??
    constraint fk_likes_users foreign key (user_id) REFERENCES users(id), -- fk_like_users
    constraint fk_likes_novels foreign key (novels_id) REFERENCES novels(id) -- constrain ketika mencoba menghubungkan 2 tabel
 -- constrain ketika mencoba menghubungkan 2 tabel
);


-- next table comments -> id , user_id, novels_id, content, image_url, created_at, updated_at
CREATE TABLE comments (
    id int AUTO_INCREMENT not null primary key,
    user_id int,
    novels_id int,
    content text NOT NULL,
    image_url text NULL,
    updated_at datetime default CURRENT_TIMESTAMP,
    created_at datetime default CURRENT_TIMESTAMP, -- ??
    constraint fk_comments_users foreign key (user_id) REFERENCES users(id), -- fk_like_users
    constraint fk_comments_novels foreign key (novels_id) REFERENCES novels(id)
);

-- kenapa comments pake image_url? nanti user bisa komen pake gambar


