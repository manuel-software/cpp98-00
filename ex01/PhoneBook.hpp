#ifndef PHONEBOOK_HPP
# define PHONEBOOK_HPP

# include "Contact.hpp"

# define SIZE 8

class PhoneBook
{
private:
	Contact	*_contacts[SIZE];
	unsigned int	_count;
	bool	_valid_contacts_index(int index) const;
	void	_set_contact(Contact *contact);
	Contact *_get_contact(unsigned int index) const;
	void	_contacts_display(void) const;
	void	_contact_display(Contact *contact, unsigned int index) const;
public:
	PhoneBook();
	~PhoneBook();
	void	contact_add(void);
	void	contacts_search(void) const;
};

#endif
